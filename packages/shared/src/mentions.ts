/** 本文中のメンション `<@ユーザーID>` */
export const MENTION_PATTERN = /<@([A-Za-z0-9_-]{1,64})>/g;

/** 本文に含まれるメンション先の ID を、重複なしで出てきた順に返す */
export function extractMentionIds(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(MENTION_PATTERN)) {
    if (match[1]) ids.add(match[1]);
  }
  return [...ids];
}

export function mentionToken(userId: string): string {
  return `<@${userId}>`;
}

export type TextSegment = { kind: 'text'; text: string } | { kind: 'mention'; userId: string };

/** 画面表示用に、本文を通常の文字とメンションに分ける */
export function splitMentions(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ kind: 'text', text: text.slice(last, start) });
    segments.push({ kind: 'mention', userId: match[1] ?? '' });
    last = start + match[0].length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}
