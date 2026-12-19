import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { User } from '@chat/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { LocalNotifier } from '../local/notifier.ts';
import { MemoryRepository } from '../memory-repository.ts';
import { MemoryTicketStore } from '../memory-tickets.ts';
import { ChatService } from '../service.ts';
import { RateLimiter } from './rate-limit.ts';
import { createRenderApp } from './server.ts';

const WEB = 'https://chat.example.com';

/** テスト用の「ID トークン」：token-<利用者 ID>。それ以外は偽物として断る */
const verifyToken = async (token: string) =>
  token.startsWith('token-') ? { sub: token.slice(6), preferredUsername: undefined } : null;

describe('Render のサーバー', () => {
  let server: Server;
  let base: string;
  let service: ChatService;
  let repo: MemoryRepository;
  let admin: User;
  let alice: User;
  const logs: { event: string; detail?: Record<string, unknown> }[] = [];
  let seq = 0;

  async function start(rateLimiter?: RateLimiter) {
    repo = new MemoryRepository();
    const notifier = new LocalNotifier();
    const tickets = new MemoryTicketStore();
    service = new ChatService({
      repo,
      notifier,
      identity: {
        createUser: async () => ({ userId: `u${++seq}` }),
        deleteUser: async () => {},
        setEnabled: async () => {},
      },
      tickets,
    });
    ({ user: admin } = await service.bootstrap({ email: 'a@example.com', displayName: '管理者' }));
    ({ user: alice } = await service.inviteUser(admin, {
      email: 'alice@example.com',
      displayName: 'アリス',
    }));
    server = createRenderApp({
      service,
      repo,
      notifier,
      tickets,
      verifyToken,
      webOrigin: WEB,
      logger: { error: (event, detail) => logs.push({ event, detail }) },
      rateLimiter,
      commit: 'abc1234',
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const api = (path: string, init: RequestInit & { user?: User } = {}) =>
    fetch(`${base}/api${path}`, {
      ...init,
      headers: {
        origin: WEB,
        'content-type': 'application/json',
        ...(init.user ? { authorization: `Bearer token-${init.user.id}` } : {}),
        ...(init.headers as Record<string, string>),
      },
    });

  /** WebSocket をつなぎ、つながったか断られたか（HTTP の状態コード）を返す */
  function connect(query: string, origin = WEB) {
    return new Promise<{ ws?: WebSocket; status?: number }>((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws${query}`, { origin });
      ws.on('open', () => resolve({ ws }));
      ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode }));
      ws.on('error', () => resolve({}));
    });
  }

  beforeEach(async () => {
    logs.length = 0;
    await start();
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('/health はログインなしで 200。動いている版（コミット）も返す', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, commit: 'abc1234' });
  });

  it('トークンがない・偽物なら 401', async () => {
    expect((await api('/me')).status).toBe(401);
    expect((await api('/me', { headers: { authorization: 'Bearer forged' } })).status).toBe(401);
  });

  it('正しいトークンなら使え、画面の URL だけに CORS を許す', async () => {
    const res = await api('/me', { user: alice });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('下見（OPTIONS）は画面の URL からだけ答え、よそのサイトは 403', async () => {
    const ok = await fetch(`${base}/api/channels`, {
      method: 'OPTIONS',
      headers: { origin: WEB, 'access-control-request-method': 'POST' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-methods')).toContain('POST');

    const evil = await fetch(`${base}/api/channels`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' },
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('よそのサイトからは、トークンがあっても使えない', async () => {
    const res = await api('/me', { user: alice, headers: { origin: 'https://evil.example.com' } });
    expect(res.status).toBe(403);
  });

  it('一時停止された人は、トークンが残っていても 401', async () => {
    await service.suspendUser(admin, alice.id);
    const res = await api('/me', { user: alice });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('suspended');
  });

  it('大きすぎる送信は 413', async () => {
    const res = await api('/channels', {
      method: 'POST',
      user: alice,
      body: JSON.stringify({ name: 'x', description: 'a'.repeat(70 * 1024) }),
    });
    expect(res.status).toBe(413);
  });

  it('同じ IP から続けて呼びすぎると 429', async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await start(new RateLimiter(0, 3));
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await api('/me', { user: alice })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });

  it('入場券でつながると、投稿がすぐ届く', async () => {
    const general = (await service.listChannels(alice))[0]!;
    const { ticket } = await (
      await api('/realtime/ticket', { method: 'POST', user: alice })
    ).json();
    const { ws } = await connect(`?ticket=${ticket}`);
    expect(ws).toBeDefined();

    const received = new Promise<string>((resolve) =>
      ws!.on('message', (data) => resolve(data.toString())),
    );
    await api(`/channels/${general.id}/messages`, {
      method: 'POST',
      user: admin,
      body: JSON.stringify({ text: 'こんにちは' }),
    });
    expect(JSON.parse(await received)).toMatchObject({ type: 'message.created' });
    ws!.close();
  });

  it('入場券は 1 回しか使えず、ない・偽物・よそのサイトからは断る', async () => {
    const { ticket } = await (
      await api('/realtime/ticket', { method: 'POST', user: alice })
    ).json();
    expect((await connect(`?ticket=${ticket}`, 'https://evil.example.com')).status).toBe(403);

    const first = await connect(`?ticket=${ticket}`);
    expect(first.ws).toBeDefined();
    first.ws!.close();
    expect((await connect(`?ticket=${ticket}`)).status).toBe(403);
    expect((await connect('')).status).toBe(403);
    expect((await connect('?ticket=forged')).status).toBe(403);
  });

  it('一時停止すると、つながっている接続も切れる', async () => {
    const { ticket } = await (
      await api('/realtime/ticket', { method: 'POST', user: alice })
    ).json();
    const { ws } = await connect(`?ticket=${ticket}`);
    const closed = new Promise<number>((resolve) => ws!.on('close', (code) => resolve(code)));
    await service.suspendUser(admin, alice.id);
    expect(await closed).toBe(4001);
  });

  it('想定外のエラーでも、ログに本文を出さない', async () => {
    const general = (await service.listChannels(alice))[0]!;
    repo.putMessage = async () => {
      throw new Error('秘密の本文');
    };
    const res = await api(`/channels/${general.id}/messages`, {
      method: 'POST',
      user: alice,
      body: JSON.stringify({ text: '秘密の本文' }),
    });
    expect(res.status).toBe(500);
    expect(JSON.stringify(logs)).not.toContain('秘密の本文');
  });
});
