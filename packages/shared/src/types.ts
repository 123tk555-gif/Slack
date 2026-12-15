/** 利用者の権限。admin は招待・アカウント削除ができる */
export type Role = 'admin' | 'member';

export interface User {
  id: string;
  /** ログインに使う ID。本人が初回ログインで決めるまでは null */
  loginId: string | null;
  /** 招待メールで届く、初回ログイン用のコード（ログインの仕組み側の名前） */
  inviteCode: string;
  /** 招待メールの送り先。ログインには使わない */
  email: string;
  displayName: string;
  role: Role;
  /** 管理者が一時停止した。停止中はログインできない（アカウントと投稿は残る） */
  suspended: boolean;
  createdAt: string;
}

/** 画面に出してよい他の利用者の情報（メールアドレスは含めない） */
export interface UserProfile {
  id: string;
  displayName: string;
}

/** public: 社内の誰でも参加できる / private: 招待された人だけ */
export type ChannelVisibility = 'public' | 'private';

export interface Channel {
  id: string;
  name: string;
  description: string;
  visibility: ChannelVisibility;
  createdBy: string;
  createdAt: string;
}

/** チャンネル一覧で使う、利用者ごとの情報付きのチャンネル */
export interface ChannelSummary extends Channel {
  isMember: boolean;
  unreadCount: number;
  /** 未読の中に自分へのメンションがあるか */
  hasUnreadMention: boolean;
}

/** 絵文字 → 付けた利用者 ID の一覧 */
export type Reactions = Record<string, string[]>;

export interface Message {
  id: string;
  channelId: string;
  /** スレッド返信なら親メッセージの ID。チャンネル直下なら null */
  parentId: string | null;
  authorId: string;
  /** メンションは `<@ユーザーID>` の形で本文に入る。削除済みなら空文字 */
  text: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  replyCount: number;
  lastReplyAt: string | null;
  reactions: Reactions;
  mentions: string[];
}

export interface MessagePage {
  messages: Message[];
  /** さらに古いメッセージを読むときに渡す値。もう無ければ null */
  nextCursor: string | null;
}

export interface MentionItem {
  message: Message;
  channelName: string;
}

export interface SearchResult {
  message: Message;
  channelName: string;
}

/** サーバーから WebSocket で届く出来事 */
export type RealtimeEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.updated'; message: Message }
  | { type: 'message.deleted'; message: Message }
  | { type: 'channel.created'; channel: Channel }
  | { type: 'channel.member_added'; channelId: string; userId: string }
  | { type: 'channel.member_removed'; channelId: string; userId: string };

/**
 * 操作の記録（監査ログ）。「誰が・いつ・何を」だけを残し、メッセージの本文は残さない。
 * 名前は記録した時点のもの（あとで名前が変わったり、削除されたりしても読めるように）
 */
export type AuditAction =
  | 'user.invited'
  | 'user.deleted'
  | 'user.suspended'
  | 'user.reactivated'
  | 'channel.created'
  | 'channel.joined'
  | 'channel.left'
  | 'channel.member_added'
  | 'channel.member_removed'
  | 'message.deleted';

export interface AuditEntry {
  id: string;
  at: string;
  action: AuditAction;
  actorId: string;
  actorName: string;
  targetUserId?: string;
  targetUserName?: string;
  channelId?: string;
  /** 非公開チャンネルの名前は、参加していない管理者に見せないよう記録しない */
  channelName?: string;
  channelVisibility?: ChannelVisibility;
  messageId?: string;
}

export interface AuditPage {
  entries: AuditEntry[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
