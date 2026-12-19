/**
 * Render で動かすときの入口。環境変数から部品を作って、サーバーを起動する。
 *
 * 必要な環境変数（render.yaml）：
 *   DATABASE_URL          Render の PostgreSQL（自動で入る）
 *   WEB_ORIGIN            画面の URL（例 https://xxxx.cloudfront.net）
 *   USER_POOL_ID          Cognito のユーザープール
 *   USER_POOL_CLIENT_ID   Cognito のアプリクライアント
 *   AWS_REGION            ap-northeast-1
 *   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  招待・停止などで Cognito を呼ぶ IAM ユーザーのキー
 * 最初の 1 回だけ：
 *   BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_NAME  利用者がまだ 1 人もいないとき、最初の管理者を招待する
 */
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import pg from 'pg';
import { CognitoIdentity } from '../aws/cognito-identity.ts';
import { LocalNotifier } from '../local/notifier.ts';
import { jsonLogger } from '../logger.ts';
import { MemoryTicketStore } from '../memory-tickets.ts';
import { PostgresRepository } from '../postgres/repository.ts';
import { ChatService } from '../service.ts';
import { createRenderApp } from './server.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がありません`);
  return value;
}

const pool = new pg.Pool({ connectionString: env('DATABASE_URL'), max: 5 });
await PostgresRepository.migrate(pool);

const repo = new PostgresRepository(pool);
const notifier = new LocalNotifier();
const tickets = new MemoryTicketStore();
const service = new ChatService({
  repo,
  notifier,
  identity: new CognitoIdentity(env('USER_POOL_ID')),
  tickets,
});

// 画面から届く ID トークンを、Cognito の公開鍵で確かめる
const verifier = CognitoJwtVerifier.create({
  userPoolId: env('USER_POOL_ID'),
  clientId: env('USER_POOL_CLIENT_ID'),
  tokenUse: 'id',
});
await verifier.hydrate();

// 最初の管理者。利用者が 1 人もいないときだけ作る（変数を消し忘れても、2 人目以降は作らない）
const adminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL;
if (adminEmail && (await repo.listUsers()).length === 0) {
  await service.bootstrap({
    email: adminEmail,
    displayName: process.env.BOOTSTRAP_ADMIN_NAME ?? '管理者',
  });
  console.log(JSON.stringify({ level: 'info', event: 'bootstrap_admin_invited' }));
}

const server = createRenderApp({
  service,
  repo,
  notifier,
  tickets,
  webOrigin: env('WEB_ORIGIN'),
  logger: jsonLogger,
  ...(process.env.RENDER_GIT_COMMIT ? { commit: process.env.RENDER_GIT_COMMIT } : {}),
  verifyToken: async (token) => {
    try {
      const payload = await verifier.verify(token);
      const preferred = payload.preferred_username;
      return {
        sub: payload.sub,
        preferredUsername: typeof preferred === 'string' ? preferred : undefined,
      };
    } catch {
      return null;
    }
  },
});

// 1 年より古い操作の記録を、起動時と 1 日ごとに消す
const purge = () =>
  repo
    .purgeOldAudit()
    .catch((e: unknown) =>
      jsonLogger.error('audit_purge_failed', { name: e instanceof Error ? e.name : 'unknown' }),
    );
void purge();
setInterval(() => void purge(), DAY_MS).unref();

const port = Number(process.env.PORT ?? 10000);
server.listen(port, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', event: 'listening', port }));
});

// Render が止めるとき（入れ替え・再起動）に、受け付け中の処理を終えてから閉じる
process.on('SIGTERM', () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 10_000).unref();
});
