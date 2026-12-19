/**
 * Render で動かすサーバー。API とリアルタイム（WebSocket）を 1 つのプロセスで受け持つ。
 * 全部 AWS の形では API Gateway がしていること（ログインの確認・CORS・回数の制限）も、ここで行う。
 * 部品は受け取る形にして、テストでは偽物を差し込めるようにしている
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { User } from '@chat/shared';
import type { LocalNotifier } from '../local/notifier.ts';
import type { Logger, Repository, TicketStore } from '../ports.ts';
import { handleApiRequest } from '../router.ts';
import type { ChatService } from '../service.ts';
import { RateLimiter } from './rate-limit.ts';

const MAX_BODY_BYTES = 64 * 1024;
/** WebSocket で受け取るのは ping だけなので、小さくてよい */
const MAX_WS_MESSAGE_BYTES = 1024;

/** ID トークンを確かめた結果。偽物・期限切れなら null */
export interface VerifiedToken {
  sub: string;
  preferredUsername?: string;
}
export type TokenVerifier = (token: string) => Promise<VerifiedToken | null>;

export interface RenderAppDeps {
  service: ChatService;
  repo: Repository;
  notifier: LocalNotifier;
  tickets: TicketStore;
  verifyToken: TokenVerifier;
  /** 画面の URL（例 https://xxxx.cloudfront.net）。ここからの呼び出しだけを許す */
  webOrigin: string;
  logger: Logger;
  rateLimiter?: RateLimiter;
  /** 動いている版（Render が入れる RENDER_GIT_COMMIT）。/health で返し、自動デプロイが入れ替わりを待つのに使う */
  commit?: string;
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? Buffer.concat(chunks).toString('utf8') : null;
}

/** Render の前段が付ける X-Forwarded-For の先頭が、利用者の IP */
export function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

const bearer = (req: IncomingMessage) => {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
};

export function createRenderApp(deps: RenderAppDeps): Server {
  const { service, repo, notifier, tickets, verifyToken, webOrigin, logger } = deps;
  const limiter = deps.rateLimiter ?? new RateLimiter();

  const corsHeaders = (origin: string | undefined): Record<string, string> =>
    origin === webOrigin
      ? {
          'access-control-allow-origin': webOrigin,
          'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-max-age': '600',
          vary: 'Origin',
        }
      : { vary: 'Origin' };

  function send(
    res: ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ) {
    const headers: Record<string, string> = {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    };
    if (status === 204 || body === null) {
      res.writeHead(status, headers).end();
      return;
    }
    res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  const error = (code: string, message: string) => ({ error: { code, message } });

  /** トークンから利用者を引く。本人が決めたユーザーID も記録に写す（aws/http-handler.ts と同じ） */
  async function actorFrom(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const verified = await verifyToken(token);
    const user = verified ? await repo.getUser(verified.sub) : null;
    return user ? service.syncLoginId(user, verified?.preferredUsername) : null;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://render.internal');
    const origin = req.headers.origin;
    const cors = corsHeaders(origin);
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { ok: true, commit: deps.commit ?? null });
      }
      if (!url.pathname.startsWith('/api/')) {
        return send(res, 404, error('not_found', '見つかりません'));
      }
      // ブラウザからの呼び出しは、自分の画面からだけ許す（下見も同じ）
      if (origin !== undefined && origin !== webOrigin) {
        return send(res, 403, error('forbidden', 'このサイトからは使えません'), cors);
      }
      if (req.method === 'OPTIONS') return send(res, 204, null, cors);

      if (!limiter.take(clientIp(req))) {
        return send(
          res,
          429,
          error('too_many_requests', '操作が多すぎます。少し待ってから試してください'),
          { ...cors, 'retry-after': '1' },
        );
      }

      const rawBody = req.method === 'GET' ? null : await readBody(req);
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
      send(res, response.status, response.body, cors);
    } catch (e) {
      if (e instanceof BodyTooLarge) {
        return send(res, 413, error('too_large', '送信内容が大きすぎます'), cors);
      }
      // 内容（本文など）は出さず、種類だけを残す
      logger.error('render_server_error', { name: e instanceof Error ? e.name : 'unknown' });
      send(res, 500, error('internal', 'サーバーでエラーが起きました'), cors);
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE_BYTES });

  const reject = (socket: Duplex, status: string) => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', 'http://render.internal');
      if (url.pathname !== '/ws') return reject(socket, '404 Not Found');
      // ほかのサイトに埋め込まれた画面からは、つながせない
      if (req.headers.origin !== webOrigin) return reject(socket, '403 Forbidden');
      if (!limiter.take(clientIp(req))) return reject(socket, '429 Too Many Requests');

      // API で受け取った使い捨ての入場券で、本人を確かめる
      const userId = await tickets.consume(url.searchParams.get('ticket') ?? '');
      const user = userId ? await repo.getUser(userId) : null;
      if (!user || user.suspended) return reject(socket, '403 Forbidden');

      wss.handleUpgrade(req, socket, head, (ws) => {
        notifier.add(user.id, ws);
        ws.on('message', (data) => {
          // 接続を保つための ping に答えるだけ。投稿は API で受け付ける
          if (data.toString() === 'ping') ws.send('pong');
        });
        ws.on('close', () => notifier.remove(user.id, ws));
        ws.on('error', () => notifier.remove(user.id, ws));
      });
    } catch (e) {
      logger.error('render_ws_error', { name: e instanceof Error ? e.name : 'unknown' });
      reject(socket, '500 Internal Server Error');
    }
  });

  server.on('close', () => wss.close());
  return server;
}
