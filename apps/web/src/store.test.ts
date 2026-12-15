import type { Message, User } from '@chat/shared';
import { describe, expect, it } from 'vitest';
import { initialState, reducer } from './store.ts';

const me: User = {
  id: 'me',
  loginId: 'me',
  inviteCode: 'inv-aaaaaaaa',
  email: 'me@example.com',
  displayName: '自分',
  role: 'member',
  suspended: false,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const message = (id: string, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: 'c1',
  parentId: null,
  authorId: 'other',
  text: id,
  createdAt: '2026-12-01T00:00:00.000Z',
  editedAt: null,
  deleted: false,
  replyCount: 0,
  lastReplyAt: null,
  reactions: {},
  mentions: [],
  ...extra,
});

const loaded = () =>
  reducer(initialState(me), {
    type: 'messages/loaded',
    channelId: 'c1',
    page: { messages: [message('A'), message('C')], nextCursor: 'A' },
    older: false,
  });

describe('reducer', () => {
  it('届いたメッセージを時刻順に入れ、同じ ID は置き換える', () => {
    let s = reducer(loaded(), { type: 'message/upsert', message: message('B') });
    s = reducer(s, { type: 'message/upsert', message: message('C', { text: '編集後' }) });
    expect(s.messages.c1?.items.map((m) => m.text)).toEqual(['A', 'B', '編集後']);
  });

  it('スレッドを開いていれば、返信はスレッドに入り、チャンネルの一覧には入らない', () => {
    let s = reducer(loaded(), { type: 'thread/open', channelId: 'c1', parentId: 'A' });
    s = reducer(s, { type: 'message/upsert', message: message('R', { parentId: 'A' }) });
    expect(s.thread?.replies.map((m) => m.id)).toEqual(['R']);
    expect(s.messages.c1?.items).toHaveLength(2);
  });

  it('開いているスレッドの親が消えたら、スレッドを閉じる', () => {
    let s = reducer(loaded(), { type: 'thread/open', channelId: 'c1', parentId: 'A' });
    s = reducer(s, { type: 'message/remove', message: message('A') });
    expect(s.thread).toBeNull();
    expect(s.messages.c1?.items.map((m) => m.id)).toEqual(['C']);
  });

  it('古いページは先頭に足す', () => {
    const s = reducer(loaded(), {
      type: 'messages/loaded',
      channelId: 'c1',
      page: { messages: [message('0')], nextCursor: null },
      older: true,
    });
    expect(s.messages.c1?.items.map((m) => m.id)).toEqual(['0', 'A', 'C']);
    expect(s.messages.c1?.nextCursor).toBeNull();
  });
});
