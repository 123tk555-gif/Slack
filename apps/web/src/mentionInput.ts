import { mentionToken, splitMentions, type UserProfile } from '@chat/shared';

/**
 * 入力欄では「@表示名」と見せ、送るときに `<@ID>` に置き換える。
 * 候補から選んだ名前だけを置き換えるので、ただの「@」付きの文字はそのまま残る。
 */
export function toWireText(text: string, picked: Map<string, string>): string {
  let out = text;
  // 長い名前から置き換えて、「田中」と「田中太郎」のような重なりを避ける
  const names = [...picked.keys()].sort((a, b) => b.length - a.length);
  for (const name of names) {
    out = out.split(`@${name}`).join(mentionToken(picked.get(name)!));
  }
  return out;
}

/** 編集のとき、保存された本文を入力欄の形に戻す */
export function toEditableText(
  text: string,
  users: Record<string, UserProfile>,
): { text: string; picked: Map<string, string> } {
  const picked = new Map<string, string>();
  const parts = splitMentions(text).map((s) => {
    if (s.kind === 'text') return s.text;
    const name = users[s.userId]?.displayName;
    if (!name) return mentionToken(s.userId);
    picked.set(name, s.userId);
    return `@${name}`;
  });
  return { text: parts.join(''), picked };
}

/** カーソル直前の「@ことば」を探す。見つかれば候補の絞り込みに使う */
export function mentionQueryAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]{0,30})$/u.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  return { start: caret - query.length - 1, query };
}
