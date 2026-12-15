/**
 * ローカル開発用サーバー。AWS なしで API・ログイン・リアルタイム配信を動かす。
 * データはメモリに置くので、止めると消える。自分の PC からだけ接続できる。
 *
 *   npm run dev -w @chat/api
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';
import type { User } from '@chat/shared';
import { MemoryRepository } from '../memory-repository.ts';
import { MemoryTicketStore } from '../memory-tickets.ts';
import { handleApiRequest } from '../router.ts';
import { ChatService } from '../service.ts';
import { LocalIdentity, MIN_PASSWORD_LENGTH, type LoginResult } from './identity.ts';
import { LocalNotifier } from './notifier.ts';
import { seed } from './seed.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3000);
const MAX_BODY_BYTES = 64 * 1024;

const repo = new MemoryRepository();
const identity = new LocalIdentity();
const notifier = new LocalNotifier();
const tickets = new MemoryTicketStore();
const service = new ChatService({
  repo,
  notifier,
  identity: {
    createUser: (input) => identity.createUser(input),
    deleteUser: async (user) => {
      await identity.deleteUser(user);
      notifier.disconnectUser(user.id);
    },
  },
  tickets,
});

const logger = {
  error(event: string, detail?: Record<string, string | number | boolean>) {
    console.error(`[error] ${event}`, detail ?? '');
  },
};

function send(res: ServerResponse, status: number, body: unknown) {
  if (status === 204 || body === null) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('body_too_large');
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? Buffer.concat(chunks).toString('utf8') : null;
}

function bearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
}

async function actorFrom(token: string | undefined): Promise<User | null> {
  const verified = identity.verify(token);
  const user = verified ? await repo.getUser(verified.userId) : null;
  // 本番で Cognito のトークンから写すのと同じく、本人が決めたユーザーID を記録に写す
  return user ? service.syncLoginId(user, verified?.loginId ?? undefined) : null;
}

function parseJson(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function sendLoginResult(res: ServerResponse, result: LoginResult) {
  if (result.kind === 'ok') return send(res, 200, { token: result.token });
  if (result.kind === 'new_password_required') {
    return send(res, 200, { challenge: 'NEW_PASSWORD_REQUIRED', session: result.session });
  }
  return send(res, 401, { error: { code: 'unauthorized', message: result.message } });
}

/** 本番の Cognito の代わりになる、ローカル専用のログイン API */
function handleAuth(path: string, raw: string | null, req: IncomingMessage, res: ServerResponse) {
  const body = parseJson(raw);
  const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');

  if (path === '/api/auth/login') {
    return sendLoginResult(res, identity.login(str('loginId'), str('password')));
  }
  if (path === '/api/auth/new-password') {
    if (str('newPassword').length < MIN_PASSWORD_LENGTH) {
      return send(res, 400, {
        error: {
          code: 'bad_request',
          message: `パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`,
        },
      });
    }
    return sendLoginResult(
      res,
      identity.completeNewPassword(str('session'), str('newPassword'), str('loginId')),
    );
  }
  if (path === '/api/auth/logout') {
    const token = bearer(req);
    if (token) identity.logout(token);
    return send(res, 204, null);
  }
  return send(res, 404, { error: { code: 'not_found', message: '見つかりません' } });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  try {
    if (req.method === 'GET' && url.pathname === '/config.json') {
      return send(res, 200, { authMode: 'local' });
    }
    if (!url.pathname.startsWith('/api/')) {
      return send(res, 404, { error: { code: 'not_found', message: '見つかりません' } });
    }

    const rawBody = req.method === 'GET' ? null : await readBody(req);
    if (req.method === 'POST' && url.pathname.startsWith('/api/auth/')) {
      return handleAuth(url.pathname, rawBody, req, res);
    }

    const response = await handleApiRequest(
      service,
      {
        method: req.method ?? 'GET',
        path: url.pathname.slice('/api'.length),
        query: Object.fromEntries(url.searchParams),
        rawBody,
        actor: await actorFrom(bearer(req)),
      },
      logger,
    );
    send(res, response.status, response.body);
  } catch (error) {
    if (error instanceof Error && error.message === 'body_too_large') {
      return send(res, 413, { error: { code: 'too_large', message: '送信内容が大きすぎます' } });
    }
    logger.error('local_server_error', { name: error instanceof Error ? error.name : 'unknown' });
    send(res, 500, { error: { code: 'internal', message: 'サーバーでエラーが起きました' } });
  }
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // 本番と同じく、API で受け取った使い捨てのチケットで接続する
  const userId =
    url.pathname === '/ws' ? await tickets.consume(url.searchParams.get('ticket') ?? '') : null;
  const user = userId ? await repo.getUser(userId) : null;
  if (!user) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    notifier.add(user.id, ws);
    ws.on('message', (data) => {
      // 接続を保つための ping に答えるだけ。投稿は API で受け付ける
      if (data.toString() === 'ping') ws.send('pong');
    });
    ws.on('close', () => notifier.remove(user.id, ws));
  });
});

await seed(service, identity);

server.listen(PORT, HOST, () => {
  console.log(`ローカル API: http://${HOST}:${PORT}  （WebSocket: ws://${HOST}:${PORT}/ws）`);
});
