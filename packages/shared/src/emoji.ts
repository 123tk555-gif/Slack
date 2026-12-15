/** リアクションに使える絵文字。任意の文字列を受け付けないよう、決まった一覧に限る */
export const REACTION_EMOJIS = [
  '👍',
  '❤️',
  '😂',
  '🎉',
  '👀',
  '🙏',
  '✅',
  '🔥',
  '😮',
  '😢',
] as const;

export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export function isReactionEmoji(value: string): value is ReactionEmoji {
  return (REACTION_EMOJIS as readonly string[]).includes(value);
}
