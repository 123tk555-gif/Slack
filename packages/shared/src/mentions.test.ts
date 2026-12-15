import { describe, expect, it } from 'vitest';
import { extractMentionIds, mentionToken, splitMentions } from './mentions.ts';

describe('extractMentionIds', () => {
  it('本文中のメンションを重複なしで返す', () => {
    expect(extractMentionIds('<@u1> と <@u2>、もう一度 <@u1>')).toEqual(['u1', 'u2']);
  });

  it('メンションがなければ空', () => {
    expect(extractMentionIds('@u1 は記号付きではないので対象外')).toEqual([]);
  });
});

describe('splitMentions', () => {
  it('文字とメンションに分ける', () => {
    expect(splitMentions(`こんにちは ${mentionToken('u1')} さん`)).toEqual([
      { kind: 'text', text: 'こんにちは ' },
      { kind: 'mention', userId: 'u1' },
      { kind: 'text', text: ' さん' },
    ]);
  });
});
