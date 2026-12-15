import { mentionToken, type RealtimeEvent, type User } from '@chat/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppError } from './errors.ts';
import { MemoryRepository } from './memory-repository.ts';
import { MemoryTicketStore } from './memory-tickets.ts';
import type { IdentityAdmin, Notifier, Repository } from './ports.ts';
import { DynamoRepository } from './aws/dynamo-repository.ts';
import { DYNAMO_ENDPOINT, createMainTable, localClient } from './aws/test-tables.ts';
import { ChatService } from './service.ts';

class RecordingNotifier implements Notifier {
  sent: { userIds: string[]; event: RealtimeEvent }[] = [];
  async notify(userIds: string[], event: RealtimeEvent) {
    this.sent.push({ userIds: [...userIds].sort(), event });
  }
}

class FakeIdentity implements IdentityAdmin {
  private seq = 0;
  deleted: string[] = [];
  async createUser() {
    this.seq += 1;
    return { userId: `user${this.seq}`, temporaryPassword: 'temp-pass' };
  }
  async deleteUser(user: { id: string }) {
    this.deleted.push(user.id);
  }
}

/** 呼ぶたびに 1 秒ずつ進む時計 */
function steppingClock(start = Date.parse('2026-12-01T00:00:00.000Z')) {
  let t = start;
  return () => new Date((t += 1000));
}

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((e) => e instanceof AppError && e.code === code);
}

/**
 * 同じ確かめを、メモリ版と DynamoDB 版の両方で流す。
 * DynamoDB 版は DYNAMO_ENDPOINT（DynamoDB Local）があるときだけ
 */
const repositories: [string, () => Promise<Repository>][] = [
  ['メモリ', async () => new MemoryRepository()],
];
if (DYNAMO_ENDPOINT) {
  repositories.push([
    'DynamoDB',
    async () => {
      const client = localClient();
      return new DynamoRepository(await createMainTable(client), client);
    },
  ]);
}

describe.each(repositories)('ChatService（保存先：%s）', (_name, createRepository) => {
  let repo: Repository;
  let notifier: RecordingNotifier;
  let identity: FakeIdentity;
  let service: ChatService;
  let admin: User;
  let alice: User;
  let bob: User;

  beforeEach(async () => {
    repo = await createRepository();
    notifier = new RecordingNotifier();
    identity = new FakeIdentity();
    service = new ChatService({
      repo,
      notifier,
      identity,
      tickets: new MemoryTicketStore(),
      now: steppingClock(),
    });
    ({ user: admin } = await service.bootstrap({
      email: 'admin@example.com',
      displayName: '管理者',
    }));
    ({ user: alice } = await service.inviteUser(admin, {
      email: 'alice@example.com',
      displayName: 'アリス',
    }));
    ({ user: bob } = await service.inviteUser(admin, {
      email: 'bob@example.com',
      displayName: 'ボブ',
    }));
    notifier.sent = [];
  });

  describe('招待とアカウント', () => {
    it('招待した人は #general に自動で参加する', async () => {
      const channels = await service.listChannels(alice);
      expect(channels.map((c) => [c.name, c.isMember])).toEqual([['general', true]]);
    });

    it('管理者以外は招待できない', async () => {
      await rejects(
        service.inviteUser(alice, { email: 'carol@example.com', displayName: 'キャロル' }),
        'forbidden',
      );
    });

    it('同じメールアドレスは二重に招待できない', async () => {
      await rejects(
        service.inviteUser(admin, { email: 'ALICE@example.com', displayName: '別人' }),
        'conflict',
      );
    });

    it('管理者はアカウントを削除でき、チャンネルからも外れる', async () => {
      const general = (await service.listChannels(admin))[0]!;
      await service.deleteUser(admin, bob.id);
      expect(identity.deleted).toEqual([bob.id]);
      expect(await repo.getUser(bob.id)).toBeNull();
      expect((await service.listMembers(admin, general.id)).map((u) => u.id)).not.toContain(bob.id);
    });

    it('自分自身は削除できない', async () => {
      await rejects(service.deleteUser(admin, admin.id), 'bad_request');
    });

    it('招待した人には招待コードがあり、ユーザーID は初回ログインまで空', async () => {
      expect(alice.inviteCode).toMatch(/^inv-[a-z2-9]{8}$/);
      expect(alice.loginId).toBeNull();
    });

    it('本人が決めたユーザーID を記録に写す（形の正しくないものは写さない）', async () => {
      const synced = await service.syncLoginId(alice, 'alice');
      expect(synced.loginId).toBe('alice');
      expect((await repo.getUser(alice.id))?.loginId).toBe('alice');
      expect((await service.syncLoginId(synced, 'Bad ID')).loginId).toBe('alice');
    });

    it('利用者一覧にメールアドレスは含まれない', async () => {
      const profiles = await service.listUserProfiles(alice);
      expect(profiles[0]).toEqual({ id: expect.any(String), displayName: expect.any(String) });
    });
  });

  describe('チャンネル', () => {
    it('公開チャンネルは全員に見え、参加すると投稿を読める', async () => {
      const channel = await service.createChannel(alice, { name: '雑談', visibility: 'public' });
      const bobView = (await service.listChannels(bob)).find((c) => c.id === channel.id);
      expect(bobView?.isMember).toBe(false);
      await rejects(service.listMessages(bob, channel.id, {}), 'forbidden');

      await service.joinChannel(bob, channel.id);
      await expect(service.listMessages(bob, channel.id, {})).resolves.toMatchObject({
        messages: [],
      });
    });

    it('同じ名前のチャンネルは作れない', async () => {
      await service.createChannel(alice, { name: 'dev', visibility: 'public' });
      await rejects(service.createChannel(bob, { name: 'dev', visibility: 'private' }), 'conflict');
    });

    it('#general からは退出できない', async () => {
      const general = (await service.listChannels(alice))[0]!;
      await rejects(service.leaveChannel(alice, general.id), 'bad_request');
    });

    it('非公開チャンネルには、参加者が招待した人だけが入れる', async () => {
      const secret = await service.createChannel(alice, { name: '人事', visibility: 'private' });
      await rejects(service.joinChannel(bob, secret.id), 'not_found');

      await service.addMember(alice, secret.id, { userId: bob.id });
      expect((await service.listChannels(bob)).some((c) => c.id === secret.id)).toBe(true);
    });
  });

  describe('通信の秘密', () => {
    it('管理者でも、参加していない非公開チャンネルは一覧に出ず、中身も読めない', async () => {
      const secret = await service.createChannel(alice, { name: '人事', visibility: 'private' });
      const msg = await service.postMessage(alice, secret.id, { text: '秘密の話' });

      expect((await service.listChannels(admin)).some((c) => c.id === secret.id)).toBe(false);
      await rejects(service.listMessages(admin, secret.id, {}), 'not_found');
      await rejects(service.listReplies(admin, secret.id, msg.id), 'not_found');
      await rejects(service.listMembers(admin, secret.id), 'not_found');
      await rejects(service.joinChannel(admin, secret.id), 'not_found');
      await rejects(service.addMember(admin, secret.id, { userId: admin.id }), 'not_found');
    });

    it('検索は参加中のチャンネルだけが対象（管理者も同じ）', async () => {
      const secret = await service.createChannel(alice, { name: '人事', visibility: 'private' });
      await service.postMessage(alice, secret.id, { text: '評価の秘密' });
      expect(await service.search(admin, { q: '秘密' })).toEqual([]);
      expect(await service.search(alice, { q: '秘密' })).toHaveLength(1);
    });

    it('非公開チャンネルの出来事は参加者にだけ届く', async () => {
      const secret = await service.createChannel(alice, { name: '人事', visibility: 'private' });
      notifier.sent = [];
      await service.postMessage(alice, secret.id, { text: '秘密の話' });
      expect(notifier.sent).toEqual([
        { userIds: [alice.id], event: expect.objectContaining({ type: 'message.created' }) },
      ]);
    });

    it('退出したチャンネルのメンションは一覧に出ない', async () => {
      const channel = await service.createChannel(alice, { name: 'proj', visibility: 'public' });
      await service.joinChannel(bob, channel.id);
      await service.postMessage(alice, channel.id, { text: `${mentionToken(bob.id)} 確認を` });
      expect(await service.listMentions(bob)).toHaveLength(1);
      await service.leaveChannel(bob, channel.id);
      expect(await service.listMentions(bob)).toEqual([]);
    });
  });

  describe('メッセージ', () => {
    let channelId: string;

    beforeEach(async () => {
      channelId = (await service.listChannels(alice))[0]!.id;
    });

    it('投稿はチャンネルの参加者全員へリアルタイムで届く', async () => {
      const message = await service.postMessage(alice, channelId, { text: 'おはよう' });
      expect(notifier.sent).toEqual([
        {
          userIds: [admin.id, alice.id, bob.id].sort(),
          event: { type: 'message.created', message },
        },
      ]);
    });

    it('古い順に並び、件数を超える分はカーソルで続きを読める', async () => {
      for (const text of ['1', '2', '3']) await service.postMessage(alice, channelId, { text });
      const first = await service.listMessages(alice, channelId, { limit: '2' });
      expect(first.messages.map((m) => m.text)).toEqual(['2', '3']);
      const second = await service.listMessages(alice, channelId, {
        limit: '2',
        before: first.nextCursor,
      });
      expect(second.messages.map((m) => m.text)).toEqual(['1']);
      expect(second.nextCursor).toBeNull();
    });

    it('編集と削除は書いた本人だけ', async () => {
      const message = await service.postMessage(alice, channelId, { text: 'はじめ' });
      await rejects(service.editMessage(bob, channelId, message.id, { text: 'x' }), 'forbidden');
      await rejects(service.deleteMessage(admin, channelId, message.id), 'forbidden');

      const edited = await service.editMessage(alice, channelId, message.id, { text: '直した' });
      expect(edited).toMatchObject({ text: '直した', editedAt: expect.any(String) });

      await service.deleteMessage(alice, channelId, message.id);
      expect((await service.listMessages(alice, channelId, {})).messages).toEqual([]);
    });

    it('別のチャンネルの ID を混ぜた操作はできない', async () => {
      const other = await service.createChannel(alice, { name: 'other', visibility: 'public' });
      const message = await service.postMessage(alice, other.id, { text: 'x' });
      await rejects(service.editMessage(alice, channelId, message.id, { text: 'y' }), 'not_found');
    });
  });

  describe('スレッド', () => {
    let channelId: string;

    beforeEach(async () => {
      channelId = (await service.listChannels(alice))[0]!.id;
    });

    it('返信すると親の返信数が増え、一覧には親だけが出る', async () => {
      const parent = await service.postMessage(alice, channelId, { text: '質問です' });
      const reply = await service.postMessage(bob, channelId, {
        text: '回答です',
        parentId: parent.id,
      });

      const thread = await service.listReplies(alice, channelId, parent.id);
      expect(thread.parent).toMatchObject({ replyCount: 1, lastReplyAt: reply.createdAt });
      expect(thread.replies.map((r) => r.text)).toEqual(['回答です']);
      expect((await service.listMessages(alice, channelId, {})).messages).toHaveLength(1);
    });

    it('返信への返信はできない', async () => {
      const parent = await service.postMessage(alice, channelId, { text: 'a' });
      const reply = await service.postMessage(bob, channelId, { text: 'b', parentId: parent.id });
      await rejects(
        service.postMessage(alice, channelId, { text: 'c', parentId: reply.id }),
        'bad_request',
      );
    });

    it('返信のある親を消すと「削除済み」として残り、返信がなくなると消える', async () => {
      const parent = await service.postMessage(alice, channelId, { text: 'a' });
      const reply = await service.postMessage(bob, channelId, { text: 'b', parentId: parent.id });

      await service.deleteMessage(alice, channelId, parent.id);
      const [kept] = (await service.listMessages(alice, channelId, {})).messages;
      expect(kept).toMatchObject({ id: parent.id, deleted: true, text: '', replyCount: 1 });

      await service.deleteMessage(bob, channelId, reply.id);
      expect((await service.listMessages(alice, channelId, {})).messages).toEqual([]);
    });
  });

  describe('リアクションとメンション', () => {
    let channelId: string;

    beforeEach(async () => {
      channelId = (await service.listChannels(alice))[0]!.id;
    });

    it('同じ絵文字をもう一度押すと外れる', async () => {
      const message = await service.postMessage(alice, channelId, { text: 'a' });
      const on = await service.toggleReaction(bob, channelId, message.id, { emoji: '👍' });
      expect(on.reactions).toEqual({ '👍': [bob.id] });
      const off = await service.toggleReaction(bob, channelId, message.id, { emoji: '👍' });
      expect(off.reactions).toEqual({});
    });

    it('一覧にない絵文字は使えない', async () => {
      const message = await service.postMessage(alice, channelId, { text: 'a' });
      await expect(
        service.toggleReaction(bob, channelId, message.id, { emoji: '💩' }),
      ).rejects.toThrow();
    });

    it('チャンネル参加者へのメンションだけが記録される', async () => {
      const secret = await service.createChannel(alice, { name: 'secret', visibility: 'private' });
      const message = await service.postMessage(alice, secret.id, {
        text: `${mentionToken(bob.id)} ${mentionToken(alice.id)}`,
      });
      // bob は参加していないので対象外。自分自身へのメンションは記録しない
      expect(message.mentions).toEqual([alice.id]);
      expect(await service.listMentions(bob)).toEqual([]);
      expect(await service.listMentions(alice)).toEqual([]);
    });

    it('メンションされた人の一覧に出て、チャンネル名も付く', async () => {
      await service.postMessage(alice, channelId, { text: `${mentionToken(bob.id)} よろしく` });
      const [item] = await service.listMentions(bob);
      expect(item).toMatchObject({ channelName: 'general', message: { authorId: alice.id } });
    });
  });

  describe('未読', () => {
    it('他の人の投稿が未読として数えられ、既読にすると 0 になる', async () => {
      const general = (await service.listChannels(bob))[0]!;
      await service.postMessage(alice, general.id, { text: '1' });
      const last = await service.postMessage(alice, general.id, {
        text: `${mentionToken(bob.id)} 2`,
      });
      await service.postMessage(bob, general.id, { text: '自分の投稿は数えない' });

      // bob は自分で投稿した時点で既読になる
      await service.markRead(bob, general.id, { at: '2026-12-01T00:00:00.000Z' });
      expect((await service.listChannels(bob))[0]).toMatchObject({
        unreadCount: 2,
        hasUnreadMention: true,
      });

      await service.markRead(bob, general.id, { at: last.createdAt });
      expect((await service.listChannels(bob))[0]).toMatchObject({
        unreadCount: 0,
        hasUnreadMention: false,
      });
    });

    it('参加していないチャンネルは既読にできない', async () => {
      const secret = await service.createChannel(alice, { name: 's', visibility: 'private' });
      await rejects(
        service.markRead(bob, secret.id, { at: '2026-12-01T00:00:00.000Z' }),
        'not_found',
      );
    });
  });
});
