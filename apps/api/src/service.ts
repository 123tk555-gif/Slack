import {
  createChannelSchema,
  editMessageSchema,
  extractMentionIds,
  loginIdSchema,
  inviteUserSchema,
  markReadSchema,
  pageQuerySchema,
  postMessageSchema,
  reactionSchema,
  searchQuerySchema,
  addMemberSchema,
  type AuditAction,
  type AuditEntry,
  type AuditPage,
  type Channel,
  type ChannelSummary,
  type MentionItem,
  type Message,
  type MessagePage,
  type RealtimeEvent,
  type SearchResult,
  type User,
  type UserProfile,
} from '@chat/shared';
import { AppError, badRequest, forbidden, notFound } from './errors.ts';
import { idCeilingAt, newId, newInviteCode } from './ids.ts';
import type { IdentityAdmin, Notifier, Repository, TicketStore } from './ports.ts';

/** 招待された人が最初に入るチャンネル */
export const DEFAULT_CHANNEL_NAME = 'general';

const UNREAD_CAP = 99;
const MENTION_LIST_LIMIT = 50;
const SEARCH_LIMIT = 50;

export interface ServiceDeps {
  repo: Repository;
  notifier: Notifier;
  identity: IdentityAdmin;
  tickets: TicketStore;
  now?: () => Date;
}

const toProfile = (user: User): UserProfile => ({ id: user.id, displayName: user.displayName });

/**
 * チャットの処理。すべての操作で「誰が」（actor）を受け取り、権限をここで確かめる。
 * 管理者でも、参加していない非公開チャンネルの内容は読めない（通信の秘密）。
 */
export class ChatService {
  private readonly repo: Repository;
  private readonly notifier: Notifier;
  private readonly identity: IdentityAdmin;
  private readonly tickets: TicketStore;
  private readonly now: () => Date;

  constructor(deps: ServiceDeps) {
    this.repo = deps.repo;
    this.notifier = deps.notifier;
    this.identity = deps.identity;
    this.tickets = deps.tickets;
    this.now = deps.now ?? (() => new Date());
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  // ---- 利用者 ----

  /** 最初の管理者と #general を作る。公開時やローカル起動時に一度だけ呼ぶ */
  async bootstrap(input: { email: string; displayName: string }) {
    const { email, displayName } = inviteUserSchema.parse({ ...input, role: 'admin' });
    const general = await this.ensureDefaultChannel();
    const existing = await this.repo.getUserByEmail(email);
    if (existing) return { user: existing, temporaryPassword: undefined, general };

    const inviteCode = newInviteCode();
    const { userId, temporaryPassword } = await this.identity.createUser({ email, inviteCode });
    const user: User = {
      id: userId,
      loginId: null,
      inviteCode,
      email,
      displayName,
      role: 'admin',
      suspended: false,
      createdAt: this.timestamp(),
    };
    await this.repo.putUser(user);
    await this.joinInternal(general.id, user.id);
    await this.audit(user, 'user.invited', { target: user });
    return { user, temporaryPassword, general };
  }

  private async ensureDefaultChannel(): Promise<Channel> {
    const found = await this.repo.getChannelByName(DEFAULT_CHANNEL_NAME);
    if (found) return found;
    const channel: Channel = {
      id: newId(this.now()),
      name: DEFAULT_CHANNEL_NAME,
      description: '全員が参加するチャンネルです',
      visibility: 'public',
      createdBy: '',
      createdAt: this.timestamp(),
    };
    await this.repo.createChannel(channel);
    return channel;
  }

  async me(actor: User): Promise<User> {
    return actor;
  }

  /**
   * 本人が初回ログインで決めたユーザーID を、こちらの記録にも写す。
   * ID の重複はログインの仕組み（Cognito）が防ぐので、ここでは形だけ確かめる
   */
  async syncLoginId(actor: User, loginId: string | undefined): Promise<User> {
    if (!loginId || actor.loginId === loginId) return actor;
    const parsed = loginIdSchema.safeParse(loginId);
    if (!parsed.success) return actor;
    await this.repo.setLoginId(actor.id, parsed.data);
    return { ...actor, loginId: parsed.data };
  }

  /** リアルタイム接続用の使い捨てチケット */
  async issueRealtimeTicket(actor: User): Promise<{ ticket: string }> {
    return { ticket: await this.tickets.issue(actor.id) };
  }

  /** メンションの候補や名前の表示に使う一覧。メールアドレスは含めない */
  async listUserProfiles(_actor: User): Promise<UserProfile[]> {
    const users = await this.repo.listUsers();
    return users.map(toProfile).sort((a, b) => a.displayName.localeCompare(b.displayName, 'ja'));
  }

  async listUsersForAdmin(actor: User): Promise<User[]> {
    this.requireAdmin(actor);
    const users = await this.repo.listUsers();
    return users.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async inviteUser(actor: User, body: unknown) {
    this.requireAdmin(actor);
    const input = inviteUserSchema.parse(body);
    if (await this.repo.getUserByEmail(input.email)) {
      throw new AppError('conflict', 'このメールアドレスはすでに招待されています');
    }
    const inviteCode = newInviteCode();
    const { userId, temporaryPassword } = await this.identity.createUser({
      email: input.email,
      inviteCode,
    });
    const user: User = {
      id: userId,
      loginId: null,
      inviteCode,
      email: input.email,
      displayName: input.displayName,
      role: input.role,
      suspended: false,
      createdAt: this.timestamp(),
    };
    await this.repo.putUser(user);
    const general = await this.ensureDefaultChannel();
    await this.joinInternal(general.id, user.id);
    await this.audit(actor, 'user.invited', { target: user });
    return { user, temporaryPassword };
  }

  async deleteUser(actor: User, userId: string): Promise<void> {
    this.requireAdmin(actor);
    if (actor.id === userId) throw badRequest('自分のアカウントは削除できません');
    const target = await this.repo.getUser(userId);
    if (!target) throw notFound('利用者が見つかりません');

    await this.identity.deleteUser({ id: target.id, inviteCode: target.inviteCode });
    await this.notifier.disconnect(userId);
    for (const channelId of await this.repo.listChannelIdsForUser(userId)) {
      await this.repo.removeMember(channelId, userId);
      await this.notifyChannel(channelId, { type: 'channel.member_removed', channelId, userId });
    }
    await this.repo.deleteUser(userId);
    await this.audit(actor, 'user.deleted', { target });
  }

  /** 一時停止。アカウントと投稿・参加は残したまま、ログインと接続を止める */
  async suspendUser(actor: User, userId: string): Promise<User> {
    const target = await this.adminTarget(actor, userId, '自分のアカウントは停止できません');
    if (target.suspended) return target;
    await this.repo.setSuspended(userId, true);
    await this.identity.setEnabled(target, false);
    await this.notifier.disconnect(userId);
    await this.audit(actor, 'user.suspended', { target });
    return { ...target, suspended: true };
  }

  async reactivateUser(actor: User, userId: string): Promise<User> {
    const target = await this.adminTarget(actor, userId, '自分のアカウントは操作できません');
    if (!target.suspended) return target;
    await this.identity.setEnabled(target, true);
    await this.repo.setSuspended(userId, false);
    await this.audit(actor, 'user.reactivated', { target });
    return { ...target, suspended: false };
  }

  /** 操作の記録を見る（管理者だけ）。中身は「誰が・いつ・何を」だけ */
  async listAudit(actor: User, query: unknown): Promise<AuditPage> {
    this.requireAdmin(actor);
    const { before, limit } = pageQuerySchema.parse(query);
    const entries = await this.repo.listAudit({ beforeId: before, limit });
    const nextCursor = entries.length === limit ? (entries[entries.length - 1]?.id ?? null) : null;
    return { entries, nextCursor };
  }

  private async adminTarget(actor: User, userId: string, selfMessage: string): Promise<User> {
    this.requireAdmin(actor);
    if (actor.id === userId) throw badRequest(selfMessage);
    const target = await this.repo.getUser(userId);
    if (!target) throw notFound('利用者が見つかりません');
    return target;
  }

  // ---- チャンネル ----

  async listChannels(actor: User): Promise<ChannelSummary[]> {
    const [channels, memberOf, lastReads, mentions] = await Promise.all([
      this.repo.listChannels(),
      this.repo.listChannelIdsForUser(actor.id),
      this.repo.getLastReads(actor.id),
      this.repo.listMentions(actor.id, MENTION_LIST_LIMIT),
    ]);
    const memberSet = new Set(memberOf);

    const visible = channels.filter((c) => c.visibility === 'public' || memberSet.has(c.id));
    const summaries = await Promise.all(
      visible.map(async (channel): Promise<ChannelSummary> => {
        const isMember = memberSet.has(channel.id);
        if (!isMember) return { ...channel, isMember, unreadCount: 0, hasUnreadMention: false };

        const lastRead = lastReads[channel.id] ?? channel.createdAt;
        const ceiling = idCeilingAt(lastRead);
        const unreadCount = await this.repo.countChannelMessagesAfter(
          channel.id,
          ceiling,
          actor.id,
          UNREAD_CAP,
        );
        const hasUnreadMention = mentions.some(
          (m) => m.channelId === channel.id && m.messageId > ceiling,
        );
        return { ...channel, isMember, unreadCount, hasUnreadMention };
      }),
    );
    return summaries.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  }

  async createChannel(actor: User, body: unknown): Promise<Channel> {
    const input = createChannelSchema.parse(body);
    const channel: Channel = {
      id: newId(this.now()),
      name: input.name,
      description: input.description,
      visibility: input.visibility,
      createdBy: actor.id,
      createdAt: this.timestamp(),
    };
    await this.repo.createChannel(channel);
    await this.joinInternal(channel.id, actor.id);
    await this.audit(actor, 'channel.created', { channel });

    if (channel.visibility === 'public') {
      const everyone = (await this.repo.listUsers()).map((u) => u.id);
      await this.notifier.notify(everyone, { type: 'channel.created', channel });
    } else {
      await this.notifier.notify([actor.id], { type: 'channel.created', channel });
    }
    return channel;
  }

  async joinChannel(actor: User, channelId: string): Promise<void> {
    const channel = await this.getChannelOrThrow(channelId);
    // 非公開チャンネルは、存在も含めて参加者以外には見せない
    if (channel.visibility !== 'public') throw notFound('チャンネルが見つかりません');
    if (await this.repo.isMember(channelId, actor.id)) return;
    await this.joinInternal(channelId, actor.id);
    await this.audit(actor, 'channel.joined', { channel });
    await this.notifyChannel(channelId, {
      type: 'channel.member_added',
      channelId,
      userId: actor.id,
    });
  }

  async leaveChannel(actor: User, channelId: string): Promise<void> {
    const channel = await this.requireMember(actor, channelId);
    if (channel.name === DEFAULT_CHANNEL_NAME) {
      throw badRequest(`#${DEFAULT_CHANNEL_NAME} からは退出できません`);
    }
    const event: RealtimeEvent = { type: 'channel.member_removed', channelId, userId: actor.id };
    const memberIds = await this.repo.listMemberIds(channelId);
    await this.repo.removeMember(channelId, actor.id);
    await this.audit(actor, 'channel.left', { channel });
    await this.notifier.notify(memberIds, event);
  }

  /**
   * チャンネルから追い出す。できるのは、チャンネルを作った人と管理者で、
   * どちらもそのチャンネルに参加している場合だけ（管理者でも、参加していない非公開チャンネルは触れない）
   */
  async removeMember(actor: User, channelId: string, userId: string): Promise<void> {
    const channel = await this.requireMember(actor, channelId);
    if (channel.createdBy !== actor.id && actor.role !== 'admin') {
      throw forbidden('チャンネルを作った人と管理者だけが、参加者を外せます');
    }
    if (channel.name === DEFAULT_CHANNEL_NAME) {
      throw badRequest(`#${DEFAULT_CHANNEL_NAME} からは外せません`);
    }
    if (userId === actor.id) throw badRequest('自分が抜けるときは「退出」を使ってください');
    if (!(await this.repo.isMember(channelId, userId))) throw notFound('この人は参加していません');

    const target = await this.repo.getUser(userId);
    const memberIds = await this.repo.listMemberIds(channelId);
    await this.repo.removeMember(channelId, userId);
    await this.audit(actor, 'channel.member_removed', { channel, target: target ?? undefined });
    await this.notifier.notify(memberIds, { type: 'channel.member_removed', channelId, userId });
  }

  async addMember(actor: User, channelId: string, body: unknown): Promise<void> {
    const channel = await this.requireMember(actor, channelId);
    const { userId } = addMemberSchema.parse(body);
    const target = await this.repo.getUser(userId);
    if (!target) throw notFound('利用者が見つかりません');
    if (await this.repo.isMember(channelId, userId)) return;
    await this.joinInternal(channelId, userId);
    await this.audit(actor, 'channel.member_added', { channel, target });
    await this.notifyChannel(channelId, { type: 'channel.member_added', channelId, userId });
  }

  async listMembers(actor: User, channelId: string): Promise<UserProfile[]> {
    await this.requireMember(actor, channelId);
    const ids = await this.repo.listMemberIds(channelId);
    const users = await Promise.all(ids.map((id) => this.repo.getUser(id)));
    return users
      .filter((u): u is User => u !== null)
      .map(toProfile)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ja'));
  }

  // ---- メッセージ ----

  async listMessages(actor: User, channelId: string, query: unknown): Promise<MessagePage> {
    await this.requireMember(actor, channelId);
    const { before, limit } = pageQuerySchema.parse(query);
    const raw = await this.repo.listChannelMessages(channelId, { beforeId: before, limit });
    const nextCursor = raw.length === limit ? (raw[raw.length - 1]?.id ?? null) : null;
    // 返信のない削除済みメッセージは表示しない
    const messages = raw.filter((m) => !m.deleted || m.replyCount > 0).reverse();
    return { messages, nextCursor };
  }

  async listReplies(
    actor: User,
    channelId: string,
    parentId: string,
  ): Promise<{ parent: Message; replies: Message[] }> {
    await this.requireMember(actor, channelId);
    const parent = await this.getMessageInChannel(channelId, parentId);
    if (parent.parentId !== null) throw badRequest('返信には、さらに返信できません');
    const replies = await this.repo.listReplies(parentId);
    return { parent, replies };
  }

  async postMessage(actor: User, channelId: string, body: unknown): Promise<Message> {
    await this.requireMember(actor, channelId);
    const input = postMessageSchema.parse(body);

    if (input.parentId !== null) {
      const parent = await this.getMessageInChannel(channelId, input.parentId);
      if (parent.parentId !== null) throw badRequest('返信には、さらに返信できません');
      if (parent.deleted) throw badRequest('削除されたメッセージには返信できません');
    }

    const createdAt = this.now();
    const memberIds = await this.repo.listMemberIds(channelId);
    const message: Message = {
      id: newId(createdAt),
      channelId,
      parentId: input.parentId,
      authorId: actor.id,
      text: input.text,
      createdAt: createdAt.toISOString(),
      editedAt: null,
      deleted: false,
      replyCount: 0,
      lastReplyAt: null,
      reactions: {},
      mentions: this.validMentions(input.text, memberIds),
    };
    await this.repo.putMessage(message);
    await this.recordMentions(message, actor.id);

    await this.notifier.notify(memberIds, { type: 'message.created', message });
    if (message.parentId !== null) {
      const parent = await this.repo.changeReplyCount(message.parentId, 1, message.createdAt);
      await this.notifier.notify(memberIds, { type: 'message.updated', message: parent });
    } else {
      await this.repo.setLastRead(actor.id, channelId, message.createdAt);
    }
    return message;
  }

  async editMessage(
    actor: User,
    channelId: string,
    messageId: string,
    body: unknown,
  ): Promise<Message> {
    await this.requireMember(actor, channelId);
    const message = await this.getMessageInChannel(channelId, messageId);
    if (message.authorId !== actor.id) throw forbidden('自分のメッセージだけ編集できます');
    if (message.deleted) throw badRequest('削除されたメッセージは編集できません');

    const { text } = editMessageSchema.parse(body);
    const memberIds = await this.repo.listMemberIds(channelId);
    const mentions = this.validMentions(text, memberIds);
    const updated = await this.repo.updateMessageText(messageId, text, mentions, this.timestamp());

    // 編集で新しく加わったメンションだけ記録する
    const added = mentions.filter((id) => !message.mentions.includes(id));
    await this.recordMentions({ ...updated, mentions: added }, actor.id);
    await this.notifier.notify(memberIds, { type: 'message.updated', message: updated });
    return updated;
  }

  async deleteMessage(actor: User, channelId: string, messageId: string): Promise<void> {
    await this.requireMember(actor, channelId);
    const message = await this.getMessageInChannel(channelId, messageId);
    if (message.authorId !== actor.id) throw forbidden('自分のメッセージだけ削除できます');
    if (message.deleted) return;
    // 本文は残さない（どのメッセージを消したかだけ）
    await this.audit(actor, 'message.deleted', {
      channel: await this.getChannelOrThrow(channelId),
      messageId,
    });

    const memberIds = await this.repo.listMemberIds(channelId);
    if (message.replyCount > 0) {
      // 返信が残るので「削除されました」として残す
      const updated = await this.repo.markMessageDeleted(messageId);
      await this.notifier.notify(memberIds, { type: 'message.updated', message: updated });
      return;
    }

    await this.repo.deleteMessage(messageId);
    const removed: Message = { ...message, deleted: true, text: '', reactions: {}, mentions: [] };
    await this.notifier.notify(memberIds, { type: 'message.deleted', message: removed });

    if (message.parentId !== null) {
      const replies = await this.repo.listReplies(message.parentId);
      const lastReplyAt = replies[replies.length - 1]?.createdAt ?? null;
      const parent = await this.repo.changeReplyCount(message.parentId, -1, lastReplyAt);
      if (parent.deleted && parent.replyCount === 0) {
        // 削除済みの親は、返信がすべて消えたら一緒に消す
        await this.repo.deleteMessage(parent.id);
        await this.notifier.notify(memberIds, { type: 'message.deleted', message: parent });
      } else {
        await this.notifier.notify(memberIds, { type: 'message.updated', message: parent });
      }
    }
  }

  async toggleReaction(
    actor: User,
    channelId: string,
    messageId: string,
    body: unknown,
  ): Promise<Message> {
    await this.requireMember(actor, channelId);
    const message = await this.getMessageInChannel(channelId, messageId);
    if (message.deleted) throw badRequest('削除されたメッセージにはリアクションできません');
    const { emoji } = reactionSchema.parse(body);
    const updated = await this.repo.toggleReaction(messageId, emoji, actor.id);
    const memberIds = await this.repo.listMemberIds(channelId);
    await this.notifier.notify(memberIds, { type: 'message.updated', message: updated });
    return updated;
  }

  // ---- 未読・メンション・検索 ----

  async markRead(actor: User, channelId: string, body: unknown): Promise<void> {
    await this.requireMember(actor, channelId);
    const { at } = markReadSchema.parse(body);
    // 未来の時刻で「全部読んだ」ことにされないよう、今より先は今に丸める
    const now = this.timestamp();
    await this.repo.setLastRead(actor.id, channelId, at > now ? now : at);
  }

  async listMentions(actor: User): Promise<MentionItem[]> {
    const [records, memberOf, channels] = await Promise.all([
      this.repo.listMentions(actor.id, MENTION_LIST_LIMIT),
      this.repo.listChannelIdsForUser(actor.id),
      this.repo.listChannels(),
    ]);
    const memberSet = new Set(memberOf);
    const names = new Map(channels.map((c) => [c.id, c.name]));

    const items = await Promise.all(
      records
        // 退出したチャンネルの内容は見せない
        .filter((r) => memberSet.has(r.channelId))
        .map(async (r): Promise<MentionItem | null> => {
          const message = await this.repo.getMessage(r.messageId);
          if (!message || message.deleted || !message.mentions.includes(actor.id)) return null;
          return { message, channelName: names.get(r.channelId) ?? '' };
        }),
    );
    return items.filter((i): i is MentionItem => i !== null);
  }

  async search(actor: User, query: unknown): Promise<SearchResult[]> {
    const { q } = searchQuerySchema.parse(query);
    // 検索対象は自分が参加しているチャンネルだけ（管理者も同じ）
    const [memberOf, channels] = await Promise.all([
      this.repo.listChannelIdsForUser(actor.id),
      this.repo.listChannels(),
    ]);
    const names = new Map(channels.map((c) => [c.id, c.name]));
    const messages = await this.repo.searchMessages(memberOf, q.toLowerCase(), SEARCH_LIMIT);
    return messages
      .filter((m) => !m.deleted)
      .map((message) => ({ message, channelName: names.get(message.channelId) ?? '' }));
  }

  // ---- 内部 ----

  /** 操作の記録を残す。非公開チャンネルは名前を残さない */
  private async audit(
    actor: User,
    action: AuditAction,
    extra: { target?: User; channel?: Channel; messageId?: string } = {},
  ): Promise<void> {
    const entry: AuditEntry = {
      id: newId(this.now()),
      at: this.timestamp(),
      action,
      actorId: actor.id,
      actorName: actor.displayName,
    };
    if (extra.target) {
      entry.targetUserId = extra.target.id;
      entry.targetUserName = extra.target.displayName;
    }
    if (extra.channel) {
      entry.channelId = extra.channel.id;
      entry.channelVisibility = extra.channel.visibility;
      if (extra.channel.visibility === 'public') entry.channelName = extra.channel.name;
    }
    if (extra.messageId) entry.messageId = extra.messageId;
    await this.repo.putAudit(entry);
  }

  private requireAdmin(actor: User): void {
    if (actor.role !== 'admin') throw forbidden('管理者だけができる操作です');
  }

  private async getChannelOrThrow(channelId: string): Promise<Channel> {
    const channel = await this.repo.getChannel(channelId);
    if (!channel) throw notFound('チャンネルが見つかりません');
    return channel;
  }

  /** 参加していなければ、非公開チャンネルは「見つからない」、公開チャンネルは「権限なし」にする */
  private async requireMember(actor: User, channelId: string): Promise<Channel> {
    const channel = await this.getChannelOrThrow(channelId);
    if (await this.repo.isMember(channelId, actor.id)) return channel;
    if (channel.visibility === 'private') throw notFound('チャンネルが見つかりません');
    throw forbidden('このチャンネルに参加していません');
  }

  private async getMessageInChannel(channelId: string, messageId: string): Promise<Message> {
    const message = await this.repo.getMessage(messageId);
    if (!message || message.channelId !== channelId) throw notFound('メッセージが見つかりません');
    return message;
  }

  private async joinInternal(channelId: string, userId: string): Promise<void> {
    await this.repo.addMember(channelId, userId);
    await this.repo.setLastRead(userId, channelId, this.timestamp());
  }

  /** チャンネル参加者へのメンションだけを有効にする */
  private validMentions(text: string, memberIds: string[]): string[] {
    const members = new Set(memberIds);
    return extractMentionIds(text).filter((id) => members.has(id));
  }

  private async recordMentions(message: Message, authorId: string): Promise<void> {
    const targets = message.mentions.filter((id) => id !== authorId);
    if (targets.length === 0) return;
    await this.repo.putMentions(
      targets.map((userId) => ({ userId, messageId: message.id, channelId: message.channelId })),
    );
  }

  private async notifyChannel(channelId: string, event: RealtimeEvent): Promise<void> {
    const memberIds = await this.repo.listMemberIds(channelId);
    const targets =
      event.type === 'channel.member_added' || event.type === 'channel.member_removed'
        ? [...new Set([...memberIds, event.userId])]
        : memberIds;
    await this.notifier.notify(targets, event);
  }
}
