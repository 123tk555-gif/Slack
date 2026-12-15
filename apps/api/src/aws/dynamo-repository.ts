import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { AuditEntry, Channel, Message, Reactions, User } from '@chat/shared';
import { conflict, notFound } from '../errors.ts';
import type { MentionRecord, Repository } from '../ports.ts';

/**
 * DynamoDB の 1 テーブルに、すべてを入れる。
 *
 *   PK                SK                中身
 *   USER#<id>         PROFILE           利用者（GSI1: USERS / <id>）
 *   EMAIL#<email>     USER              メールアドレスの重複防止（userId）
 *   USER#<id>         MEMBEROF#<cid>    参加しているチャンネル
 *   USER#<id>         READ#<cid>        最後に読んだ時刻
 *   USER#<id>         MENTION#<mid>     自分へのメンション（channelId）
 *   CHANNEL#<id>      META              チャンネル（GSI1: CHANNELS / <id>）
 *   CHANNEL#<id>      MEMBER#<uid>      参加者
 *   CHANNELNAME#<名>  CHANNEL           チャンネル名の重複防止
 *   AUDIT             <id>              操作の記録（ttl で 1 年後に自動で消える）
 *   MSG#<id>          MSG               メッセージ
 *        GSI1: CH#<cid>（チャンネル直下）または TH#<親id>（返信） / <id>
 *        GSI2: CHALL#<cid>（返信も含む。検索用） / <id>
 */
export class DynamoRepository implements Repository {
  private readonly db: DynamoDBDocumentClient;

  constructor(
    private readonly table: string,
    client: DynamoDBClient = new DynamoDBClient({}),
  ) {
    this.db = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  // ---- 共通 ----

  private async get<T>(PK: string, SK: string): Promise<T | null> {
    const res = await this.db.send(new GetCommand({ TableName: this.table, Key: { PK, SK } }));
    return (res.Item as T | undefined) ?? null;
  }

  /** ページをたどってすべて読む（max 件で打ち切り） */
  private async queryAll(input: Omit<QueryCommandInput, 'TableName'>, max = 10_000) {
    const items: Record<string, unknown>[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await this.db.send(
        new QueryCommand({ ...input, TableName: this.table, ExclusiveStartKey }),
      );
      items.push(...((res.Items ?? []) as Record<string, unknown>[]));
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey && items.length < max);
    return items.slice(0, max);
  }

  private queryPrefix(PK: string, prefix: string, options: Partial<QueryCommandInput> = {}) {
    return this.queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': PK, ':prefix': prefix },
      ...options,
    });
  }

  private async batchDelete(keys: { PK: string; SK: string }[]) {
    for (let i = 0; i < keys.length; i += 25) {
      let requests = keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } }));
      // 処理しきれなかった分は、やり直す
      for (let attempt = 0; requests.length > 0 && attempt < 5; attempt++) {
        const res = await this.db.send(
          new BatchWriteCommand({ RequestItems: { [this.table]: requests } }),
        );
        requests = (res.UnprocessedItems?.[this.table] ?? []) as typeof requests;
      }
    }
  }

  // ---- 利用者 ----

  async putUser(user: User) {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: this.table,
              Item: {
                PK: `USER#${user.id}`,
                SK: 'PROFILE',
                GSI1PK: 'USERS',
                GSI1SK: user.id,
                ...user,
              },
            },
          },
          {
            Put: {
              TableName: this.table,
              Item: { PK: `EMAIL#${user.email}`, SK: 'USER', userId: user.id },
            },
          },
        ],
      }),
    );
  }

  async setLoginId(userId: string, loginId: string) {
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: `USER#${userId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET loginId = :loginId',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':loginId': loginId },
      }),
    );
  }

  async setSuspended(userId: string, suspended: boolean) {
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: `USER#${userId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET suspended = :s',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':s': suspended },
      }),
    );
  }

  async putAudit(entry: AuditEntry) {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: 'AUDIT',
          SK: entry.id,
          ttl: Math.floor(Date.parse(entry.at) / 1000) + AUDIT_TTL_SECONDS,
          ...entry,
        },
      }),
    );
  }

  async listAudit(options: { beforeId?: string; limit: number }) {
    const res = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: options.beforeId ? 'PK = :pk AND SK < :before' : 'PK = :pk',
        ExpressionAttributeValues: {
          ':pk': 'AUDIT',
          ...(options.beforeId ? { ':before': options.beforeId } : {}),
        },
        ScanIndexForward: false,
        Limit: options.limit,
      }),
    );
    return (res.Items ?? []).map((i) => {
      const { PK: _pk, SK: _sk, ttl: _ttl, ...entry } = i;
      return entry as AuditEntry;
    });
  }

  async getUser(id: string) {
    const item = await this.get<User>(`USER#${id}`, 'PROFILE');
    return item ? toUser(item) : null;
  }

  async getUserByEmail(email: string) {
    const ref = await this.get<{ userId: string }>(`EMAIL#${email}`, 'USER');
    return ref ? this.getUser(ref.userId) : null;
  }

  async listUsers() {
    const items = await this.queryAll({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'USERS' },
    });
    return items.map((i) => toUser(i as unknown as User));
  }

  async deleteUser(id: string) {
    const user = await this.getUser(id);
    // 参加・既読・メンションなど、この利用者の項目をまとめて消す
    const owned = await this.queryAll({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `USER#${id}` },
      ProjectionExpression: 'PK, SK',
    });
    const keys = owned.map((i) => ({ PK: String(i.PK), SK: String(i.SK) }));
    if (user) keys.push({ PK: `EMAIL#${user.email}`, SK: 'USER' });
    await this.batchDelete(keys);
  }

  // ---- チャンネル ----

  async createChannel(channel: Channel) {
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: { PK: `CHANNELNAME#${channel.name}`, SK: 'CHANNEL', channelId: channel.id },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: {
                  PK: `CHANNEL#${channel.id}`,
                  SK: 'META',
                  GSI1PK: 'CHANNELS',
                  GSI1SK: channel.id,
                  ...channel,
                },
              },
            },
          ],
        }),
      );
    } catch (error) {
      const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      if (reasons?.some((r) => r.Code === 'ConditionalCheckFailed')) {
        throw conflict('同じ名前のチャンネルがすでにあります');
      }
      throw error;
    }
  }

  async getChannel(id: string) {
    const item = await this.get<Channel>(`CHANNEL#${id}`, 'META');
    return item ? toChannel(item) : null;
  }

  async getChannelByName(name: string) {
    const ref = await this.get<{ channelId: string }>(`CHANNELNAME#${name}`, 'CHANNEL');
    return ref ? this.getChannel(ref.channelId) : null;
  }

  async listChannels() {
    const items = await this.queryAll({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'CHANNELS' },
    });
    return items.map((i) => toChannel(i as unknown as Channel));
  }

  async addMember(channelId: string, userId: string) {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: this.table,
              Item: { PK: `CHANNEL#${channelId}`, SK: `MEMBER#${userId}`, userId },
            },
          },
          {
            Put: {
              TableName: this.table,
              Item: { PK: `USER#${userId}`, SK: `MEMBEROF#${channelId}`, channelId },
            },
          },
        ],
      }),
    );
  }

  async removeMember(channelId: string, userId: string) {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: this.table,
              Key: { PK: `CHANNEL#${channelId}`, SK: `MEMBER#${userId}` },
            },
          },
          {
            Delete: {
              TableName: this.table,
              Key: { PK: `USER#${userId}`, SK: `MEMBEROF#${channelId}` },
            },
          },
          {
            Delete: {
              TableName: this.table,
              Key: { PK: `USER#${userId}`, SK: `READ#${channelId}` },
            },
          },
        ],
      }),
    );
  }

  async isMember(channelId: string, userId: string) {
    return (await this.get(`CHANNEL#${channelId}`, `MEMBER#${userId}`)) !== null;
  }

  async listMemberIds(channelId: string) {
    const items = await this.queryPrefix(`CHANNEL#${channelId}`, 'MEMBER#');
    return items.map((i) => String(i.userId));
  }

  async listChannelIdsForUser(userId: string) {
    const items = await this.queryPrefix(`USER#${userId}`, 'MEMBEROF#');
    return items.map((i) => String(i.channelId));
  }

  // ---- メッセージ ----

  async putMessage(message: Message) {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: `MSG#${message.id}`,
          SK: 'MSG',
          GSI1PK: message.parentId === null ? `CH#${message.channelId}` : `TH#${message.parentId}`,
          GSI1SK: message.id,
          GSI2PK: `CHALL#${message.channelId}`,
          GSI2SK: message.id,
          textLower: message.text.toLowerCase(),
          version: 0,
          ...message,
        },
      }),
    );
  }

  async getMessage(id: string) {
    const item = await this.get<Message>(`MSG#${id}`, 'MSG');
    return item ? toMessage(item) : null;
  }

  async listChannelMessages(channelId: string, options: { beforeId?: string; limit: number }) {
    const res = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: 'GSI1',
        KeyConditionExpression: options.beforeId
          ? 'GSI1PK = :pk AND GSI1SK < :before'
          : 'GSI1PK = :pk',
        ExpressionAttributeValues: {
          ':pk': `CH#${channelId}`,
          ...(options.beforeId ? { ':before': options.beforeId } : {}),
        },
        ScanIndexForward: false,
        Limit: options.limit,
      }),
    );
    return (res.Items ?? []).map((i) => toMessage(i as Message));
  }

  async listReplies(parentId: string) {
    const items = await this.queryAll({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `TH#${parentId}` },
    });
    return items.map((i) => toMessage(i as unknown as Message));
  }

  async countChannelMessagesAfter(
    channelId: string,
    afterId: string,
    excludeAuthorId: string,
    cap: number,
  ) {
    let count = 0;
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: 'GSI1',
          KeyConditionExpression: 'GSI1PK = :pk AND GSI1SK > :after',
          FilterExpression: 'authorId <> :me AND deleted = :false',
          ExpressionAttributeValues: {
            ':pk': `CH#${channelId}`,
            ':after': afterId,
            ':me': excludeAuthorId,
            ':false': false,
          },
          Select: 'COUNT',
          ExclusiveStartKey,
        }),
      );
      count += res.Count ?? 0;
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey && count < cap);
    return Math.min(count, cap);
  }

  private async update(
    id: string,
    input: {
      UpdateExpression: string;
      ExpressionAttributeValues?: Record<string, unknown>;
      ExpressionAttributeNames?: Record<string, string>;
      ConditionExpression?: string;
    },
  ): Promise<Message> {
    try {
      const res = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { PK: `MSG#${id}`, SK: 'MSG' },
          ...input,
          ConditionExpression: input.ConditionExpression
            ? `attribute_exists(PK) AND ${input.ConditionExpression}`
            : 'attribute_exists(PK)',
          ReturnValues: 'ALL_NEW',
        }),
      );
      return toMessage(res.Attributes as Message);
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException && !input.ConditionExpression) {
        throw notFound('メッセージが見つかりません');
      }
      throw error;
    }
  }

  updateMessageText(id: string, text: string, mentions: string[], editedAt: string) {
    return this.update(id, {
      UpdateExpression:
        'SET #text = :text, textLower = :lower, mentions = :mentions, editedAt = :at',
      ExpressionAttributeNames: { '#text': 'text' },
      ExpressionAttributeValues: {
        ':text': text,
        ':lower': text.toLowerCase(),
        ':mentions': mentions,
        ':at': editedAt,
      },
    });
  }

  markMessageDeleted(id: string) {
    return this.update(id, {
      UpdateExpression:
        'SET deleted = :true, #text = :empty, textLower = :empty, reactions = :none, mentions = :nobody',
      ExpressionAttributeNames: { '#text': 'text' },
      ExpressionAttributeValues: { ':true': true, ':empty': '', ':none': {}, ':nobody': [] },
    });
  }

  async deleteMessage(id: string) {
    await this.db.send(
      new DeleteCommand({ TableName: this.table, Key: { PK: `MSG#${id}`, SK: 'MSG' } }),
    );
  }

  changeReplyCount(parentId: string, delta: number, lastReplyAt: string | null) {
    return this.update(parentId, {
      UpdateExpression: 'ADD replyCount :delta SET lastReplyAt = :at',
      ExpressionAttributeValues: { ':delta': delta, ':at': lastReplyAt },
    });
  }

  /** 読んでから書く。同時に押されたときは、版の番号で気づいてやり直す */
  async toggleReaction(id: string, emoji: string, userId: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.get<Message & { version?: number }>(`MSG#${id}`, 'MSG');
      if (!current) throw notFound('メッセージが見つかりません');
      const reactions: Reactions = { ...(current.reactions ?? {}) };
      const users = reactions[emoji] ?? [];
      const next = users.includes(userId) ? users.filter((u) => u !== userId) : [...users, userId];
      if (next.length > 0) reactions[emoji] = next;
      else delete reactions[emoji];

      const version = current.version ?? 0;
      try {
        return await this.update(id, {
          UpdateExpression: 'SET reactions = :reactions, version = :next',
          ConditionExpression: '(version = :version OR attribute_not_exists(version))',
          ExpressionAttributeValues: {
            ':reactions': reactions,
            ':version': version,
            ':next': version + 1,
          },
        });
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error;
      }
    }
    throw conflict('混み合っています。もう一度押してください');
  }

  /**
   * 簡易な検索。チャンネルごとに新しい順に読み、本文（小文字）に含むものを集める。
   * 1 チャンネルあたり読むのは最近の SEARCH_SCAN_PER_CHANNEL 件まで（それより古いものは出ない）
   */
  async searchMessages(channelIds: string[], needle: string, limit: number) {
    const perChannel = await Promise.all(
      channelIds.map(async (channelId) => {
        const found: Message[] = [];
        let scanned = 0;
        let ExclusiveStartKey: Record<string, unknown> | undefined;
        do {
          const res = await this.db.send(
            new QueryCommand({
              TableName: this.table,
              IndexName: 'GSI2',
              KeyConditionExpression: 'GSI2PK = :pk',
              FilterExpression: 'contains(textLower, :needle)',
              ExpressionAttributeValues: { ':pk': `CHALL#${channelId}`, ':needle': needle },
              ScanIndexForward: false,
              Limit: 500,
              ExclusiveStartKey,
            }),
          );
          scanned += res.ScannedCount ?? 0;
          found.push(...(res.Items ?? []).map((i) => toMessage(i as Message)));
          ExclusiveStartKey = res.LastEvaluatedKey;
        } while (ExclusiveStartKey && found.length < limit && scanned < SEARCH_SCAN_PER_CHANNEL);
        return found;
      }),
    );
    return perChannel
      .flat()
      .sort((a, b) => b.id.localeCompare(a.id))
      .slice(0, limit);
  }

  // ---- 既読・メンション ----

  async setLastRead(userId: string, channelId: string, at: string) {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: `USER#${userId}`, SK: `READ#${channelId}`, channelId, at },
      }),
    );
  }

  async getLastReads(userId: string) {
    const items = await this.queryPrefix(`USER#${userId}`, 'READ#');
    return Object.fromEntries(items.map((i) => [String(i.channelId), String(i.at)]));
  }

  async putMentions(records: MentionRecord[]) {
    await Promise.all(
      records.map((r) =>
        this.db.send(
          new PutCommand({
            TableName: this.table,
            Item: { PK: `USER#${r.userId}`, SK: `MENTION#${r.messageId}`, ...r },
          }),
        ),
      ),
    );
  }

  async listMentions(userId: string, limit: number) {
    const res = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':prefix': 'MENTION#' },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((i) => ({
      userId: String(i.userId),
      messageId: String(i.messageId),
      channelId: String(i.channelId),
    }));
  }
}

export const SEARCH_SCAN_PER_CHANNEL = 2000;
const AUDIT_TTL_SECONDS = 365 * 24 * 60 * 60;

// 保存用の項目（PK など）を取り除き、画面に返す形にそろえる

function toUser(i: User): User {
  return {
    id: i.id,
    loginId: i.loginId ?? null,
    inviteCode: i.inviteCode,
    email: i.email,
    displayName: i.displayName,
    role: i.role,
    suspended: i.suspended ?? false,
    createdAt: i.createdAt,
  };
}

function toChannel(i: Channel): Channel {
  return {
    id: i.id,
    name: i.name,
    description: i.description ?? '',
    visibility: i.visibility,
    createdBy: i.createdBy,
    createdAt: i.createdAt,
  };
}

function toMessage(i: Message): Message {
  return {
    id: i.id,
    channelId: i.channelId,
    parentId: i.parentId ?? null,
    authorId: i.authorId,
    text: i.text ?? '',
    createdAt: i.createdAt,
    editedAt: i.editedAt ?? null,
    deleted: i.deleted ?? false,
    replyCount: Number(i.replyCount ?? 0),
    lastReplyAt: i.lastReplyAt ?? null,
    reactions: i.reactions ?? {},
    mentions: i.mentions ?? [],
  };
}
