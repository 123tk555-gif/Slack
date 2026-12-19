import type { Message } from '@chat/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { PostgresRepository } from './repository.ts';
import { POSTGRES_URL, closeTestPools, createTestRepository } from './test-db.ts';

const message = (id: string, text: string, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: 'C1',
  parentId: null,
  authorId: 'U1',
  text,
  createdAt: '2026-12-01T00:00:00.000Z',
  editedAt: null,
  deleted: false,
  replyCount: 0,
  lastReplyAt: null,
  reactions: {},
  mentions: [],
  ...extra,
});

/** PostgreSQL 版だけの確かめ（共通の振る舞いは service.test.ts で 3 つの保存先に流している） */
describe.skipIf(!POSTGRES_URL)('PostgresRepository', () => {
  let repo: PostgresRepository;

  beforeEach(async () => {
    repo = await createTestRepository();
  });

  afterAll(closeTestPools);

  it('同時に何人がリアクションを押しても、取りこぼさない', async () => {
    await repo.putMessage(message('M1', 'こんにちは'));
    const users = Array.from({ length: 10 }, (_, i) => `U${i}`);
    await Promise.all(users.map((u) => repo.toggleReaction('M1', '👍', u)));
    const saved = await repo.getMessage('M1');
    expect([...(saved?.reactions['👍'] ?? [])].sort()).toEqual([...users].sort());
  });

  it('同時に返信が来ても、返信数がずれない', async () => {
    await repo.putMessage(message('M1', '親'));
    await Promise.all(
      Array.from({ length: 10 }, () => repo.changeReplyCount('M1', 1, '2026-12-01T00:00:01.000Z')),
    );
    expect((await repo.getMessage('M1'))?.replyCount).toBe(10);
  });

  it('検索で「%」や「_」を入れても、その文字そのものを探す', async () => {
    await repo.putMessage(message('M1', '進捗は 50% です'));
    await repo.putMessage(message('M2', '進捗は 50 です'));
    await repo.putMessage(message('M3', 'file_name を直す'));
    await repo.putMessage(message('M4', 'filexname を直す'));
    expect((await repo.searchMessages(['C1'], '50%', 10)).map((m) => m.id)).toEqual(['M1']);
    expect((await repo.searchMessages(['C1'], 'file_name', 10)).map((m) => m.id)).toEqual(['M3']);
  });

  it('参加していないチャンネルのメッセージは、検索に出ない', async () => {
    await repo.putMessage(message('M1', '秘密の話', { channelId: 'SECRET' }));
    expect(await repo.searchMessages(['C1'], '秘密', 10)).toEqual([]);
    expect(await repo.searchMessages([], '秘密', 10)).toEqual([]);
  });

  it('1 年より古い操作の記録を消し、新しいものは残す', async () => {
    const entry = (id: string, at: string) => ({
      id,
      at,
      action: 'user.invited' as const,
      actorId: 'U1',
      actorName: '管理者',
    });
    await repo.putAudit(entry('A1', '2025-11-30T00:00:00.000Z'));
    await repo.putAudit(entry('A2', '2025-12-02T00:00:00.000Z'));
    const removed = await repo.purgeOldAudit(new Date('2026-12-01T00:00:00.000Z'));
    expect(removed).toBe(1);
    expect((await repo.listAudit({ limit: 10 })).map((e) => e.id)).toEqual(['A2']);
  });

  it('ID は文字の順（＝時刻の順）で並ぶ', async () => {
    // 時刻順の ID は数字と英大文字。言語ごとの並べ方に左右されないことを確かめる
    for (const id of ['01HZZ', '01HZa', '01Hz0', '01H00']) {
      await repo.putMessage(message(id, id));
    }
    const ids = (await repo.listChannelMessages('C1', { limit: 10 })).map((m) => m.id);
    expect(ids).toEqual(['01Hz0', '01HZa', '01HZZ', '01H00']);
  });
});
