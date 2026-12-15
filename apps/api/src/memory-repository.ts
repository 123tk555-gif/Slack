import type { AuditEntry, Channel, Message, User } from '@chat/shared';
import { conflict, notFound } from './errors.ts';
import type { MentionRecord, Repository } from './ports.ts';

const clone = <T>(value: T): T => structuredClone(value);

/** ローカル開発とテスト用。プロセスを止めると内容は消える */
export class MemoryRepository implements Repository {
  private users = new Map<string, User>();
  private channels = new Map<string, Channel>();
  private members = new Map<string, Set<string>>();
  private messages = new Map<string, Message>();
  private lastReads = new Map<string, Record<string, string>>();
  private mentions = new Map<string, MentionRecord[]>();
  private audits: AuditEntry[] = [];

  async putUser(user: User) {
    this.users.set(user.id, clone(user));
  }

  async setLoginId(userId: string, loginId: string) {
    const user = this.users.get(userId);
    if (user) user.loginId = loginId;
  }

  async setSuspended(userId: string, suspended: boolean) {
    const user = this.users.get(userId);
    if (user) user.suspended = suspended;
  }

  async putAudit(entry: AuditEntry) {
    this.audits.push(clone(entry));
  }

  async listAudit(options: { beforeId?: string; limit: number }) {
    return this.audits
      .filter((e) => options.beforeId === undefined || e.id < options.beforeId)
      .sort((a, b) => b.id.localeCompare(a.id))
      .slice(0, options.limit)
      .map(clone);
  }

  async getUser(id: string) {
    const user = this.users.get(id);
    return user ? clone(user) : null;
  }

  async getUserByEmail(email: string) {
    const user = [...this.users.values()].find((u) => u.email === email);
    return user ? clone(user) : null;
  }

  async listUsers() {
    return [...this.users.values()].map(clone);
  }

  async deleteUser(id: string) {
    this.users.delete(id);
    this.lastReads.delete(id);
    this.mentions.delete(id);
  }

  async createChannel(channel: Channel) {
    if ([...this.channels.values()].some((c) => c.name === channel.name)) {
      throw conflict('同じ名前のチャンネルがすでにあります');
    }
    this.channels.set(channel.id, clone(channel));
    this.members.set(channel.id, new Set());
  }

  async getChannel(id: string) {
    const channel = this.channels.get(id);
    return channel ? clone(channel) : null;
  }

  async getChannelByName(name: string) {
    const channel = [...this.channels.values()].find((c) => c.name === name);
    return channel ? clone(channel) : null;
  }

  async listChannels() {
    return [...this.channels.values()].map(clone);
  }

  async addMember(channelId: string, userId: string) {
    this.members.get(channelId)?.add(userId);
  }

  async removeMember(channelId: string, userId: string) {
    this.members.get(channelId)?.delete(userId);
  }

  async isMember(channelId: string, userId: string) {
    return this.members.get(channelId)?.has(userId) ?? false;
  }

  async listMemberIds(channelId: string) {
    return [...(this.members.get(channelId) ?? [])];
  }

  async listChannelIdsForUser(userId: string) {
    return [...this.members.entries()].filter(([, ids]) => ids.has(userId)).map(([id]) => id);
  }

  async putMessage(message: Message) {
    this.messages.set(message.id, clone(message));
  }

  async getMessage(id: string) {
    const message = this.messages.get(id);
    return message ? clone(message) : null;
  }

  async listChannelMessages(channelId: string, options: { beforeId?: string; limit: number }) {
    return [...this.messages.values()]
      .filter(
        (m) =>
          m.channelId === channelId &&
          m.parentId === null &&
          (options.beforeId === undefined || m.id < options.beforeId),
      )
      .sort((a, b) => b.id.localeCompare(a.id))
      .slice(0, options.limit)
      .map(clone);
  }

  async listReplies(parentId: string) {
    return [...this.messages.values()]
      .filter((m) => m.parentId === parentId)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(clone);
  }

  async countChannelMessagesAfter(
    channelId: string,
    afterId: string,
    excludeAuthorId: string,
    cap: number,
  ) {
    const count = [...this.messages.values()].filter(
      (m) =>
        m.channelId === channelId &&
        m.parentId === null &&
        m.id > afterId &&
        m.authorId !== excludeAuthorId &&
        !m.deleted,
    ).length;
    return Math.min(count, cap);
  }

  private mustGet(id: string): Message {
    const message = this.messages.get(id);
    if (!message) throw notFound('メッセージが見つかりません');
    return message;
  }

  async updateMessageText(id: string, text: string, mentions: string[], editedAt: string) {
    const message = this.mustGet(id);
    Object.assign(message, { text, mentions, editedAt });
    return clone(message);
  }

  async markMessageDeleted(id: string) {
    const message = this.mustGet(id);
    Object.assign(message, { deleted: true, text: '', reactions: {}, mentions: [] });
    return clone(message);
  }

  async deleteMessage(id: string) {
    this.messages.delete(id);
  }

  async changeReplyCount(parentId: string, delta: number, lastReplyAt: string | null) {
    const parent = this.mustGet(parentId);
    parent.replyCount = Math.max(0, parent.replyCount + delta);
    parent.lastReplyAt = lastReplyAt;
    return clone(parent);
  }

  async toggleReaction(id: string, emoji: string, userId: string) {
    const message = this.mustGet(id);
    const users = message.reactions[emoji] ?? [];
    const next = users.includes(userId) ? users.filter((u) => u !== userId) : [...users, userId];
    if (next.length > 0) message.reactions[emoji] = next;
    else delete message.reactions[emoji];
    return clone(message);
  }

  async searchMessages(channelIds: string[], needle: string, limit: number) {
    const allowed = new Set(channelIds);
    return [...this.messages.values()]
      .filter((m) => allowed.has(m.channelId) && m.text.toLowerCase().includes(needle))
      .sort((a, b) => b.id.localeCompare(a.id))
      .slice(0, limit)
      .map(clone);
  }

  async setLastRead(userId: string, channelId: string, at: string) {
    const reads = this.lastReads.get(userId) ?? {};
    reads[channelId] = at;
    this.lastReads.set(userId, reads);
  }

  async getLastReads(userId: string) {
    return { ...(this.lastReads.get(userId) ?? {}) };
  }

  async putMentions(records: MentionRecord[]) {
    for (const record of records) {
      const list = this.mentions.get(record.userId) ?? [];
      if (!list.some((r) => r.messageId === record.messageId)) list.push(clone(record));
      this.mentions.set(record.userId, list);
    }
  }

  async listMentions(userId: string, limit: number) {
    return [...(this.mentions.get(userId) ?? [])]
      .sort((a, b) => b.messageId.localeCompare(a.messageId))
      .slice(0, limit)
      .map(clone);
  }
}
