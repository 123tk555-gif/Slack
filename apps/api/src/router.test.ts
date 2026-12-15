import type { User } from '@chat/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from './memory-repository.ts';
import { MemoryTicketStore } from './memory-tickets.ts';
import { handleApiRequest, type ApiRequest } from './router.ts';
import { ChatService } from './service.ts';

describe('handleApiRequest', () => {
  let service: ChatService;
  let admin: User;
  const logs: { event: string; detail?: Record<string, unknown> }[] = [];
  const logger = {
    error: (event: string, detail?: Record<string, unknown>) => logs.push({ event, detail }),
  };

  beforeEach(async () => {
    logs.length = 0;
    service = new ChatService({
      repo: new MemoryRepository(),
      notifier: { notify: async () => {}, disconnect: async () => {} },
      identity: {
        createUser: async () => ({ userId: 'u1' }),
        deleteUser: async () => {},
        setEnabled: async () => {},
      },
      tickets: new MemoryTicketStore(),
    });
    ({ user: admin } = await service.bootstrap({ email: 'a@example.com', displayName: 'A' }));
  });

  const call = (partial: Partial<ApiRequest>) =>
    handleApiRequest(
      service,
      { method: 'GET', path: '/', query: {}, rawBody: null, actor: admin, ...partial },
      logger,
    );

  it('ログインしていなければ 401', async () => {
    const res = await call({ path: '/channels', actor: null });
    expect(res.status).toBe(401);
  });

  it('/health だけはログインなしで 200', async () => {
    expect(await call({ path: '/health', actor: null })).toEqual({
      status: 200,
      body: { ok: true },
    });
  });

  it('一時停止された人は、ログインが残っていても 401', async () => {
    const res = await call({ path: '/channels', actor: { ...admin, suspended: true } });
    expect(res).toMatchObject({ status: 401, body: { error: { code: 'suspended' } } });
  });

  it('ない URL は 404、使えない方法は 405', async () => {
    expect((await call({ path: '/nope' })).status).toBe(404);
    expect((await call({ path: '/channels', method: 'PUT' })).status).toBe(405);
  });

  it('投稿すると 200 で、本文のない応答は 204', async () => {
    const channels = (await call({ path: '/channels' })).body as { id: string }[];
    const channelId = channels[0]!.id;
    const posted = await call({
      method: 'POST',
      path: `/channels/${channelId}/messages`,
      rawBody: JSON.stringify({ text: 'こんにちは' }),
    });
    expect(posted).toMatchObject({ status: 200, body: { text: 'こんにちは' } });

    const read = await call({
      method: 'POST',
      path: `/channels/${channelId}/read`,
      rawBody: JSON.stringify({ at: new Date().toISOString() }),
    });
    expect(read.status).toBe(204);
  });

  it('入力の誤りは 400 で、項目名付きのメッセージを返す', async () => {
    const res = await call({
      method: 'POST',
      path: '/channels',
      rawBody: JSON.stringify({ name: '', visibility: 'public' }),
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { code: 'bad_request', message: expect.stringContaining('name') },
    });
  });

  it('壊れた JSON や不正な ID は 400', async () => {
    expect((await call({ method: 'POST', path: '/channels', rawBody: '{' })).status).toBe(400);
    expect((await call({ path: '/channels/a.b/members' })).status).toBe(400);
  });

  it('想定外のエラーは 500 にし、ログにはエラーの文言（利用者の内容を含みうる）を出さない', async () => {
    service.postMessage = async () => {
      throw new Error('本文: 秘密の話');
    };
    const res = await call({
      method: 'POST',
      path: '/channels/abc/messages',
      rawBody: JSON.stringify({ text: '秘密の話' }),
    });
    expect(res.status).toBe(500);
    expect(JSON.stringify(logs)).not.toContain('秘密');
    expect(logs[0]?.event).toBe('unhandled_error');
  });
});
