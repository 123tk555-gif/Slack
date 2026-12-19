/**
 * Render の形を、自分の PC で通して動かすための開発用サーバー。
 *   docker compose up -d postgres
 *   npm run dev:render
 *
 * - 3100 番：Render で動かすのと同じサーバー（createRenderApp）。保存先は PostgreSQL
 * - 3000 番：画面の設定（config.json）と、Cognito の代わりのログイン（/api/auth/*）だけ
 * 画面（5173 番）から見ると、API は別のサイト（3100 番）になるので、
 * 本番と同じく CORS と WebSocket の接続元の確認が働く
 */
import { createServer } from 'node:http';
import pg from 'pg';
import { LocalIdentity, MIN_PASSWORD_LENGTH } from '../local/identity.ts';
import { LocalNotifier } from '../local/notifier.ts';
import { seed } from '../local/seed.ts';
import { jsonLogger } from '../logger.ts';
import { MemoryTicketStore } from '../memory-tickets.ts';
import { PostgresRepository } from '../postgres/repository.ts';
import { ChatService } from '../service.ts';
import { RateLimiter } from './rate-limit.ts';
import { createRenderApp } from './server.ts';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://chat:local@localhost:55432/chat';
const API_PORT = 3100;
const WEB_ORIGIN = 'http://localhost:5173';
const SCHEMA = 'render_dev';

// 起動のたびに、開発用の置き場を作り直す（初期データから始める）
const admin = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`);
await admin.end();

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: 5,
  options: `-c search_path=${SCHEMA}`,
});
await PostgresRepository.migrate(pool);

const repo = new PostgresRepository(pool);
const identity = new LocalIdentity();
const notifier = new LocalNotifier();
const tickets = new MemoryTicketStore();
const service = new ChatService({ repo, notifier, identity, tickets });
await seed(service, identity);

const api = createRenderApp({
  service,
  repo,
  notifier,
  tickets,
  webOrigin: WEB_ORIGIN,
  logger: jsonLogger,
  // 開発ではブラウザのテストが続けて呼ぶので、上限をゆるめる
  rateLimiter: new RateLimiter(1000, 1000),
  verifyToken: async (token) => {
    const verified = identity.verify(token);
    return verified
      ? { sub: verified.userId, preferredUsername: verified.loginId ?? undefined }
      : null;
  },
});
api.listen(API_PORT, '127.0.0.1');

// 画面の設定と、Cognito の代わりのログイン
const send = (res: import('node:http').ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body === null ? '' : JSON.stringify(body));
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/config.json') {
    return send(res, 200, {
      authMode: 'local',
      apiUrl: `http://127.0.0.1:${API_PORT}/api`,
      wsUrl: `ws://127.0.0.1:${API_PORT}/ws`,
    });
  }
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/auth/')) {
    return send(res, 404, { error: { code: 'not_found', message: '見つかりません' } });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, string>;

  const reply = (result: ReturnType<LocalIdentity['login']>) => {
    if (result.kind === 'ok') return send(res, 200, { token: result.token });
    if (result.kind === 'new_password_required') {
      return send(res, 200, { challenge: 'NEW_PASSWORD_REQUIRED', session: result.session });
    }
    return send(res, 401, { error: { code: 'unauthorized', message: result.message } });
  };
  if (url.pathname === '/api/auth/login') {
    return reply(identity.login(body.loginId ?? '', body.password ?? ''));
  }
  if (url.pathname === '/api/auth/new-password') {
    if ((body.newPassword ?? '').length < MIN_PASSWORD_LENGTH) {
      const message = `パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`;
      return send(res, 400, { error: { code: 'bad_request', message } });
    }
    return reply(
      identity.completeNewPassword(body.session ?? '', body.newPassword ?? '', body.loginId ?? ''),
    );
  }
  if (url.pathname === '/api/auth/logout') {
    const token = req.headers.authorization?.slice(7);
    if (token) identity.logout(token);
    return send(res, 204, null);
  }
  return send(res, 404, { error: { code: 'not_found', message: '見つかりません' } });
}).listen(3000, '127.0.0.1', () => {
  console.log(
    `Render の形（開発用）: API http://127.0.0.1:${API_PORT}  ログイン http://127.0.0.1:3000`,
  );
});
