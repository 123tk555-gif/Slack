import type { AuditEntry, Channel, Message, Reactions, User } from '@chat/shared';
import type { Pool, PoolClient } from 'pg';
import { conflict, notFound } from '../errors.ts';
import type { MentionRecord, Repository } from '../ports.ts';

/** 操作の記録を残す期間。DynamoDB 版の ttl と同じ 1 年 */
export const AUDIT_RETENTION_DAYS = 365;

/**
 * 表の形。起動のたびに流してよい（ないものだけ作る）。
 * ID は時刻順に並ぶ文字列なので、文字の並びが変わらないよう COLLATE "C" で比べる。
 * 時刻は画面とやりとりする ISO 形式の文字列のまま持つ（文字の順＝時刻の順）
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id           text COLLATE "C" PRIMARY KEY,
  login_id     text UNIQUE,
  invite_code  text NOT NULL,
  email        text NOT NULL UNIQUE,
  display_name text NOT NULL,
  role         text NOT NULL,
  suspended    boolean NOT NULL DEFAULT false,
  created_at   text NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id          text COLLATE "C" PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  description text NOT NULL,
  visibility  text NOT NULL,
  created_by  text NOT NULL,
  created_at  text NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  channel_id text COLLATE "C" NOT NULL,
  user_id    text COLLATE "C" NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_by_user ON members (user_id);
CREATE TABLE IF NOT EXISTS messages (
  id            text COLLATE "C" PRIMARY KEY,
  channel_id    text COLLATE "C" NOT NULL,
  parent_id     text COLLATE "C",
  author_id     text NOT NULL,
  text          text NOT NULL,
  created_at    text NOT NULL,
  edited_at     text,
  deleted       boolean NOT NULL DEFAULT false,
  reply_count   integer NOT NULL DEFAULT 0,
  last_reply_at text,
  reactions     jsonb NOT NULL DEFAULT '{}',
  mentions      jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS messages_by_channel ON messages (channel_id, id) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS messages_by_parent ON messages (parent_id, id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_all_by_channel ON messages (channel_id, id);
CREATE TABLE IF NOT EXISTS last_reads (
  user_id    text COLLATE "C" NOT NULL,
  channel_id text COLLATE "C" NOT NULL,
  at         text NOT NULL,
  PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS mentions (
  user_id    text COLLATE "C" NOT NULL,
  message_id text COLLATE "C" NOT NULL,
  channel_id text COLLATE "C" NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE TABLE IF NOT EXISTS audit (
  id    text COLLATE "C" PRIMARY KEY,
  at    text NOT NULL,
  entry jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_by_time ON audit (at);
`;

type Row = Record<string, unknown>;

const str = (v: unknown) => v as string;
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : (v as string));

function toUser(r: Row): User {
  return {
    id: str(r.id),
    loginId: strOrNull(r.login_id),
    inviteCode: str(r.invite_code),
    email: str(r.email),
    displayName: str(r.display_name),
    role: r.role as User['role'],
    suspended: Boolean(r.suspended),
    createdAt: str(r.created_at),
  };
}

function toChannel(r: Row): Channel {
  return {
    id: str(r.id),
    name: str(r.name),
    description: str(r.description),
    visibility: r.visibility as Channel['visibility'],
    createdBy: str(r.created_by),
    createdAt: str(r.created_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: str(r.id),
    channelId: str(r.channel_id),
    parentId: strOrNull(r.parent_id),
    authorId: str(r.author_id),
    text: str(r.text),
    createdAt: str(r.created_at),
    editedAt: strOrNull(r.edited_at),
    deleted: Boolean(r.deleted),
    replyCount: Number(r.reply_count),
    lastReplyAt: strOrNull(r.last_reply_at),
    reactions: (r.reactions ?? {}) as Reactions,
    mentions: (r.mentions ?? []) as string[],
  };
}

/** PostgreSQL の一意制約の違反 */
const isUniqueViolation = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505';

/**
 * Render の形で使う保存先（PostgreSQL）。
 * 振る舞いはメモリ版・DynamoDB 版と同じにする（同じテストを流して確かめる）
 */
export class PostgresRepository implements Repository {
  constructor(private readonly pool: Pool) {}

  /** 表を作る。起動時に 1 回呼ぶ */
  static async migrate(pool: Pool): Promise<void> {
    await pool.query(SCHEMA);
  }

  /** 1 年より古い操作の記録を消す。消した件数を返す */
  async purgeOldAudit(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
    const res = await this.pool.query('DELETE FROM audit WHERE at < $1', [cutoff]);
    return res.rowCount ?? 0;
  }

  private async rows(sql: string, params: unknown[] = []): Promise<Row[]> {
    return (await this.pool.query(sql, params)).rows as Row[];
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  // ---- 利用者 ----

  async putUser(user: User) {
    try {
      await this.pool.query(
        `INSERT INTO users (id, login_id, invite_code, email, display_name, role, suspended, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           login_id = EXCLUDED.login_id, invite_code = EXCLUDED.invite_code,
           email = EXCLUDED.email, display_name = EXCLUDED.display_name,
           role = EXCLUDED.role, suspended = EXCLUDED.suspended`,
        [
          user.id,
          user.loginId,
          user.inviteCode,
          user.email,
          user.displayName,
          user.role,
          user.suspended,
          user.createdAt,
        ],
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('このメールアドレスはすでに招待されています');
      throw e;
    }
  }

  async setLoginId(userId: string, loginId: string) {
    await this.pool.query('UPDATE users SET login_id = $2 WHERE id = $1', [userId, loginId]);
  }

  async setSuspended(userId: string, suspended: boolean) {
    await this.pool.query('UPDATE users SET suspended = $2 WHERE id = $1', [userId, suspended]);
  }

  async getUser(id: string) {
    const [row] = await this.rows('SELECT * FROM users WHERE id = $1', [id]);
    return row ? toUser(row) : null;
  }

  async getUserByEmail(email: string) {
    const [row] = await this.rows('SELECT * FROM users WHERE email = $1', [email]);
    return row ? toUser(row) : null;
  }

  async listUsers() {
    return (await this.rows('SELECT * FROM users ORDER BY id')).map(toUser);
  }

  async deleteUser(id: string) {
    await this.transaction(async (c) => {
      await c.query('DELETE FROM last_reads WHERE user_id = $1', [id]);
      await c.query('DELETE FROM mentions WHERE user_id = $1', [id]);
      await c.query('DELETE FROM members WHERE user_id = $1', [id]);
      await c.query('DELETE FROM users WHERE id = $1', [id]);
    });
  }

  // ---- チャンネル ----

  async createChannel(channel: Channel) {
    try {
      await this.pool.query(
        `INSERT INTO channels (id, name, description, visibility, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          channel.id,
          channel.name,
          channel.description,
          channel.visibility,
          channel.createdBy,
          channel.createdAt,
        ],
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('同じ名前のチャンネルがすでにあります');
      throw e;
    }
  }

  async getChannel(id: string) {
    const [row] = await this.rows('SELECT * FROM channels WHERE id = $1', [id]);
    return row ? toChannel(row) : null;
  }

  async getChannelByName(name: string) {
    const [row] = await this.rows('SELECT * FROM channels WHERE name = $1', [name]);
    return row ? toChannel(row) : null;
  }

  async listChannels() {
    return (await this.rows('SELECT * FROM channels ORDER BY id')).map(toChannel);
  }

  async addMember(channelId: string, userId: string) {
    await this.pool.query(
      'INSERT INTO members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [channelId, userId],
    );
  }

  async removeMember(channelId: string, userId: string) {
    await this.pool.query('DELETE FROM members WHERE channel_id = $1 AND user_id = $2', [
      channelId,
      userId,
    ]);
  }

  async isMember(channelId: string, userId: string) {
    const rows = await this.rows('SELECT 1 FROM members WHERE channel_id = $1 AND user_id = $2', [
      channelId,
      userId,
    ]);
    return rows.length > 0;
  }

  async listMemberIds(channelId: string) {
    const rows = await this.rows(
      'SELECT user_id FROM members WHERE channel_id = $1 ORDER BY user_id',
      [channelId],
    );
    return rows.map((r) => str(r.user_id));
  }

  async listChannelIdsForUser(userId: string) {
    const rows = await this.rows(
      'SELECT channel_id FROM members WHERE user_id = $1 ORDER BY channel_id',
      [userId],
    );
    return rows.map((r) => str(r.channel_id));
  }

  // ---- メッセージ ----

  async putMessage(m: Message) {
    await this.pool.query(
      `INSERT INTO messages (id, channel_id, parent_id, author_id, text, created_at, edited_at,
                             deleted, reply_count, last_reply_at, reactions, mentions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET
         text = EXCLUDED.text, edited_at = EXCLUDED.edited_at, deleted = EXCLUDED.deleted,
         reply_count = EXCLUDED.reply_count, last_reply_at = EXCLUDED.last_reply_at,
         reactions = EXCLUDED.reactions, mentions = EXCLUDED.mentions`,
      [
        m.id,
        m.channelId,
        m.parentId,
        m.authorId,
        m.text,
        m.createdAt,
        m.editedAt,
        m.deleted,
        m.replyCount,
        m.lastReplyAt,
        JSON.stringify(m.reactions),
        JSON.stringify(m.mentions),
      ],
    );
  }

  async getMessage(id: string) {
    const [row] = await this.rows('SELECT * FROM messages WHERE id = $1', [id]);
    return row ? toMessage(row) : null;
  }

  async listChannelMessages(channelId: string, options: { beforeId?: string; limit: number }) {
    const rows = await this.rows(
      `SELECT * FROM messages
       WHERE channel_id = $1 AND parent_id IS NULL AND ($2::text IS NULL OR id < $2)
       ORDER BY id DESC LIMIT $3`,
      [channelId, options.beforeId ?? null, options.limit],
    );
    return rows.map(toMessage);
  }

  async listReplies(parentId: string) {
    const rows = await this.rows('SELECT * FROM messages WHERE parent_id = $1 ORDER BY id', [
      parentId,
    ]);
    return rows.map(toMessage);
  }

  async countChannelMessagesAfter(
    channelId: string,
    afterId: string,
    excludeAuthorId: string,
    cap: number,
  ) {
    const [row] = await this.rows(
      `SELECT count(*)::int AS n FROM (
         SELECT 1 FROM messages
         WHERE channel_id = $1 AND parent_id IS NULL AND id > $2
           AND author_id <> $3 AND NOT deleted
         LIMIT $4
       ) AS recent`,
      [channelId, afterId, excludeAuthorId, cap],
    );
    return Number(row?.n ?? 0);
  }

  /** 更新した行を返す。なければ 404 */
  private async updateOne(sql: string, params: unknown[]): Promise<Message> {
    const [row] = await this.rows(sql, params);
    if (!row) throw notFound('メッセージが見つかりません');
    return toMessage(row);
  }

  async updateMessageText(id: string, text: string, mentions: string[], editedAt: string) {
    return this.updateOne(
      'UPDATE messages SET text = $2, mentions = $3, edited_at = $4 WHERE id = $1 RETURNING *',
      [id, text, JSON.stringify(mentions), editedAt],
    );
  }

  async markMessageDeleted(id: string) {
    return this.updateOne(
      `UPDATE messages SET deleted = true, text = '', reactions = '{}', mentions = '[]'
       WHERE id = $1 RETURNING *`,
      [id],
    );
  }

  async deleteMessage(id: string) {
    await this.pool.query('DELETE FROM messages WHERE id = $1', [id]);
  }

  async changeReplyCount(parentId: string, delta: number, lastReplyAt: string | null) {
    // 1 文で増減するので、同時に返信が来ても数がずれない
    return this.updateOne(
      `UPDATE messages SET reply_count = GREATEST(0, reply_count + $2), last_reply_at = $3
       WHERE id = $1 RETURNING *`,
      [parentId, delta, lastReplyAt],
    );
  }

  async toggleReaction(id: string, emoji: string, userId: string) {
    // 行をロックしてから付け外しするので、同時に押しても片方が消えない
    return this.transaction(async (c) => {
      const { rows } = await c.query('SELECT reactions FROM messages WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const row = rows[0] as Row | undefined;
      if (!row) throw notFound('メッセージが見つかりません');
      const reactions = { ...((row.reactions ?? {}) as Reactions) };
      const users = reactions[emoji] ?? [];
      const next = users.includes(userId) ? users.filter((u) => u !== userId) : [...users, userId];
      if (next.length > 0) reactions[emoji] = next;
      else delete reactions[emoji];
      const updated = await c.query(
        'UPDATE messages SET reactions = $2 WHERE id = $1 RETURNING *',
        [id, JSON.stringify(reactions)],
      );
      return toMessage(updated.rows[0] as Row);
    });
  }

  async searchMessages(channelIds: string[], needle: string, limit: number) {
    if (channelIds.length === 0) return [];
    // strpos は記号（% や _）を特別に扱わないので、入力をそのまま探せる
    const rows = await this.rows(
      `SELECT * FROM messages
       WHERE channel_id = ANY($1::text[]) AND strpos(lower(text), $2) > 0
       ORDER BY id DESC LIMIT $3`,
      [channelIds, needle, limit],
    );
    return rows.map(toMessage);
  }

  // ---- 既読 ----

  async setLastRead(userId: string, channelId: string, at: string) {
    await this.pool.query(
      `INSERT INTO last_reads (user_id, channel_id, at) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, channel_id) DO UPDATE SET at = EXCLUDED.at`,
      [userId, channelId, at],
    );
  }

  async getLastReads(userId: string) {
    const rows = await this.rows('SELECT channel_id, at FROM last_reads WHERE user_id = $1', [
      userId,
    ]);
    return Object.fromEntries(rows.map((r) => [str(r.channel_id), str(r.at)]));
  }

  // ---- 操作の記録 ----

  async putAudit(entry: AuditEntry) {
    await this.pool.query('INSERT INTO audit (id, at, entry) VALUES ($1, $2, $3)', [
      entry.id,
      entry.at,
      JSON.stringify(entry),
    ]);
  }

  async listAudit(options: { beforeId?: string; limit: number }) {
    const rows = await this.rows(
      `SELECT entry FROM audit WHERE ($1::text IS NULL OR id < $1) ORDER BY id DESC LIMIT $2`,
      [options.beforeId ?? null, options.limit],
    );
    return rows.map((r) => r.entry as AuditEntry);
  }

  // ---- メンション ----

  async putMentions(records: MentionRecord[]) {
    for (const r of records) {
      await this.pool.query(
        `INSERT INTO mentions (user_id, message_id, channel_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [r.userId, r.messageId, r.channelId],
      );
    }
  }

  async listMentions(userId: string, limit: number) {
    const rows = await this.rows(
      `SELECT user_id, message_id, channel_id FROM mentions
       WHERE user_id = $1 ORDER BY message_id DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map((r) => ({
      userId: str(r.user_id),
      messageId: str(r.message_id),
      channelId: str(r.channel_id),
    }));
  }
}
