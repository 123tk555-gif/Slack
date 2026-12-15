import type { AuditEntry, Channel, Message, RealtimeEvent, User } from '@chat/shared';

export interface MentionRecord {
  userId: string;
  messageId: string;
  channelId: string;
}

/**
 * データの読み書き。本番は DynamoDB、ローカルとテストはメモリ版を使う。
 * 権限の確認はここではなく ChatService で行う。
 */
export interface Repository {
  putUser(user: User): Promise<void>;
  /** 本人が決めたユーザーID を記録する */
  setLoginId(userId: string, loginId: string): Promise<void>;
  setSuspended(userId: string, suspended: boolean): Promise<void>;
  getUser(id: string): Promise<User | null>;
  getUserByEmail(email: string): Promise<User | null>;
  listUsers(): Promise<User[]>;
  deleteUser(id: string): Promise<void>;

  /** 同じ名前のチャンネルがあれば AppError('conflict') を投げる */
  createChannel(channel: Channel): Promise<void>;
  getChannel(id: string): Promise<Channel | null>;
  getChannelByName(name: string): Promise<Channel | null>;
  listChannels(): Promise<Channel[]>;

  addMember(channelId: string, userId: string): Promise<void>;
  removeMember(channelId: string, userId: string): Promise<void>;
  isMember(channelId: string, userId: string): Promise<boolean>;
  listMemberIds(channelId: string): Promise<string[]>;
  listChannelIdsForUser(userId: string): Promise<string[]>;

  putMessage(message: Message): Promise<void>;
  getMessage(id: string): Promise<Message | null>;
  /** チャンネル直下のメッセージを新しい順に。beforeId より古いものだけ */
  listChannelMessages(
    channelId: string,
    options: { beforeId?: string; limit: number },
  ): Promise<Message[]>;
  /** スレッド返信を古い順に */
  listReplies(parentId: string): Promise<Message[]>;
  /** afterId より新しい、excludeAuthorId 以外が書いたチャンネル直下のメッセージ数（cap で打ち切り） */
  countChannelMessagesAfter(
    channelId: string,
    afterId: string,
    excludeAuthorId: string,
    cap: number,
  ): Promise<number>;
  updateMessageText(
    id: string,
    text: string,
    mentions: string[],
    editedAt: string,
  ): Promise<Message>;
  /** 返信のある親メッセージを「削除済み」にする（本文・リアクションを消す） */
  markMessageDeleted(id: string): Promise<Message>;
  deleteMessage(id: string): Promise<void>;
  /** 親メッセージの返信数を増減し、更新後の親を返す */
  changeReplyCount(parentId: string, delta: number, lastReplyAt: string | null): Promise<Message>;
  /** 付いていなければ付け、付いていれば外す。更新後のメッセージを返す */
  toggleReaction(id: string, emoji: string, userId: string): Promise<Message>;
  /** 指定チャンネルのメッセージ（返信を含む）から、本文に needle を含むものを新しい順に */
  searchMessages(channelIds: string[], needle: string, limit: number): Promise<Message[]>;

  setLastRead(userId: string, channelId: string, at: string): Promise<void>;
  /** チャンネル ID → 最後に読んだ時刻 */
  getLastReads(userId: string): Promise<Record<string, string>>;

  /** 操作の記録。1 年たつと自動で消える */
  putAudit(entry: AuditEntry): Promise<void>;
  /** 新しい順。beforeId より古いものだけ */
  listAudit(options: { beforeId?: string; limit: number }): Promise<AuditEntry[]>;

  putMentions(records: MentionRecord[]): Promise<void>;
  /** 新しい順 */
  listMentions(userId: string, limit: number): Promise<MentionRecord[]>;
}

/** リアルタイムの出来事を、指定した利用者の接続中の画面へ届ける */
export interface Notifier {
  notify(userIds: string[], event: RealtimeEvent): Promise<void>;
  /** 一時停止・削除した人の接続を、その場で切る */
  disconnect(userId: string): Promise<void>;
}

/** ログイン用のアカウント（本番は Cognito）の作成・削除 */
export interface IdentityAdmin {
  /**
   * 招待する。初回ログインには招待コードを使う（メールアドレスではログインできない）。
   * ローカルでは仮パスワードを返す（本番はメールで届くので返さない）
   */
  createUser(input: {
    email: string;
    inviteCode: string;
  }): Promise<{ userId: string; temporaryPassword?: string }>;
  /** ログインの仕組み側では招待コードが名前なので、利用者の情報を渡す */
  deleteUser(user: { id: string; inviteCode: string }): Promise<void>;
  /** 一時停止（false）と再開（true）。止めるときは、発行済みのログインも取り消す */
  setEnabled(user: { id: string; inviteCode: string }, enabled: boolean): Promise<void>;
}

/**
 * WebSocket の接続に使う、使い捨てのチケット。
 * 接続の URL にログインのトークンをそのまま載せると記録に残りうるので、短い期限のものに替える
 */
export interface TicketStore {
  issue(userId: string): Promise<string>;
  /** 有効なら利用者 ID を返し、同時に使えなくする */
  consume(ticket: string): Promise<string | null>;
}

/** メッセージ本文などの利用者の内容は渡さないこと（通信の秘密） */
export interface Logger {
  error(event: string, detail?: Record<string, string | number | boolean>): void;
}
