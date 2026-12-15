import { z } from 'zod';
import { REACTION_EMOJIS } from './emoji.ts';

export const LIMITS = {
  channelName: 80,
  channelDescription: 250,
  messageText: 4000,
  displayName: 50,
  searchQuery: 100,
  pageSize: 50,
} as const;

const trimmed = (max: number) => z.string().trim().min(1).max(max);

/** チャンネル名：文字・数字・ハイフン・アンダースコアのみ（日本語も可） */
export const channelNameSchema = trimmed(LIMITS.channelName).regex(
  /^[\p{L}\p{N}_-]+$/u,
  'チャンネル名に使えるのは文字・数字・「-」「_」だけです',
);

export const createChannelSchema = z.object({
  name: channelNameSchema,
  description: z.string().trim().max(LIMITS.channelDescription).default(''),
  visibility: z.enum(['public', 'private']),
});
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const addMemberSchema = z.object({ userId: z.string().min(1).max(64) });

export const postMessageSchema = z.object({
  text: trimmed(LIMITS.messageText),
  parentId: z.string().min(1).max(64).nullable().default(null),
});
export type PostMessageInput = z.infer<typeof postMessageSchema>;

export const editMessageSchema = z.object({ text: trimmed(LIMITS.messageText) });

export const reactionSchema = z.object({ emoji: z.enum(REACTION_EMOJIS) });

export const markReadSchema = z.object({ at: z.string().datetime() });

/** ログインに使うユーザーID：英小文字で始まり、英小文字・数字・「.」「_」「-」で 3〜32 文字 */
export const LOGIN_ID_PATTERN = /^[a-z][a-z0-9._-]{2,31}$/;
/** 招待コードは inv- で始まる。見分けがつくよう、ユーザーID には使わせない */
export const INVITE_CODE_PREFIX = 'inv-';

export const loginIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    LOGIN_ID_PATTERN,
    'ユーザーID は英小文字で始め、英小文字・数字・「.」「_」「-」で 3〜32 文字にしてください',
  )
  .refine((id) => !id.startsWith(INVITE_CODE_PREFIX), {
    message: `「${INVITE_CODE_PREFIX}」で始まるユーザーID は使えません`,
  });

export const inviteUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  displayName: trimmed(LIMITS.displayName),
  role: z.enum(['admin', 'member']).default('member'),
});
export type InviteUserInput = z.infer<typeof inviteUserSchema>;

export const searchQuerySchema = z.object({ q: trimmed(LIMITS.searchQuery) });

export const pageQuerySchema = z.object({
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(LIMITS.pageSize),
});
