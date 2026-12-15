import { describe, expect, it } from 'vitest';
import { mentionQueryAt, toEditableText, toWireText } from './mentionInput.ts';

describe('toWireText', () => {
  it('候補から選んだ名前だけを <@ID> に置き換える', () => {
    const picked = new Map([['田中', 'u1']]);
    expect(toWireText('@田中 さんと @佐藤 さん', picked)).toBe('<@u1> さんと @佐藤 さん');
  });

  it('名前が重なっても、長い名前を優先する', () => {
    const picked = new Map([
      ['田中', 'u1'],
      ['田中太郎', 'u2'],
    ]);
    expect(toWireText('@田中太郎 と @田中', picked)).toBe('<@u2> と <@u1>');
  });
});

describe('toEditableText', () => {
  it('保存された本文を入力欄の形に戻し、選んだ名前を覚える', () => {
    const result = toEditableText('<@u1> 確認を', { u1: { id: 'u1', displayName: '田中' } });
    expect(result.text).toBe('@田中 確認を');
    expect(toWireText(result.text, result.picked)).toBe('<@u1> 確認を');
  });
});

describe('mentionQueryAt', () => {
  it('カーソル直前の @ことば を見つける', () => {
    expect(mentionQueryAt('こんにちは @た', 8)).toEqual({ start: 6, query: 'た' });
  });

  it('メールアドレスの @ は対象にしない', () => {
    expect(mentionQueryAt('a@example', 9)).toBeNull();
  });
});
