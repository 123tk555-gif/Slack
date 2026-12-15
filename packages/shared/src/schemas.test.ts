import { describe, expect, it } from 'vitest';
import {
  createChannelSchema,
  inviteUserSchema,
  loginIdSchema,
  postMessageSchema,
  reactionSchema,
} from './schemas.ts';

describe('createChannelSchema', () => {
  it('日本語のチャンネル名を受け付ける', () => {
    const result = createChannelSchema.parse({ name: '営業-東京', visibility: 'public' });
    expect(result).toEqual({ name: '営業-東京', description: '', visibility: 'public' });
  });

  it('空白や記号を含む名前は受け付けない', () => {
    expect(createChannelSchema.safeParse({ name: 'a b', visibility: 'public' }).success).toBe(
      false,
    );
  });
});

describe('postMessageSchema', () => {
  it('空白だけの本文は受け付けない', () => {
    expect(postMessageSchema.safeParse({ text: '   ' }).success).toBe(false);
  });

  it('長すぎる本文は受け付けない', () => {
    expect(postMessageSchema.safeParse({ text: 'あ'.repeat(4001) }).success).toBe(false);
  });
});

describe('reactionSchema', () => {
  it('一覧にない絵文字は受け付けない', () => {
    expect(reactionSchema.safeParse({ emoji: '<script>' }).success).toBe(false);
  });
});

describe('inviteUserSchema', () => {
  it('メールアドレスを小文字にそろえる', () => {
    expect(inviteUserSchema.parse({ email: 'Taro@Example.com', displayName: '太郎' })).toEqual({
      email: 'taro@example.com',
      displayName: '太郎',
      role: 'member',
    });
  });
});

describe('loginIdSchema', () => {
  it('大文字は小文字にそろえる', () => {
    expect(loginIdSchema.parse('Tanaka01')).toBe('tanaka01');
  });

  it.each(['ab', '1abc', 'tanaka@example.com', 'a b c', 'inv-abc12345', 'a'.repeat(33)])(
    '「%s」は使えない',
    (id) => {
      expect(loginIdSchema.safeParse(id).success).toBe(false);
    },
  );
});
