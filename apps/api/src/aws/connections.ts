import { randomBytes } from 'node:crypto';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import type { TicketStore } from '../ports.ts';

const TICKET_TTL_SECONDS = 60;
/** API Gateway の WebSocket は最長 2 時間でつながりが切れる。消し忘れても、少し後に自動で消える */
const CONNECTION_TTL_SECONDS = 3 * 60 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * 接続とチケットの置き場（Connections テーブル）。期限（ttl）が来たら DynamoDB が自動で消す。
 *
 *   PK               SK              中身
 *   CONN#<接続id>     META            userId
 *   USER#<id>        CONN#<接続id>   その利用者の接続の一覧
 *   TICKET#<チケット> META            userId（一度使ったら消す）
 */
export class ConnectionStore implements TicketStore {
  private readonly db: DynamoDBDocumentClient;

  constructor(
    private readonly table: string,
    client: DynamoDBClient = new DynamoDBClient({}),
  ) {
    this.db = DynamoDBDocumentClient.from(client);
  }

  async issue(userId: string) {
    const ticket = randomBytes(24).toString('base64url');
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: `TICKET#${ticket}`,
          SK: 'META',
          userId,
          ttl: nowSeconds() + TICKET_TTL_SECONDS,
        },
      }),
    );
    return ticket;
  }

  async consume(ticket: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(ticket)) return null;
    try {
      // 消すのと同時に中身を受け取る。2 回目は消す物が無いので失敗する（使い回せない）
      const res = await this.db.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { PK: `TICKET#${ticket}`, SK: 'META' },
          ConditionExpression: 'attribute_exists(PK) AND #ttl > :now',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':now': nowSeconds() },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return typeof res.Attributes?.userId === 'string' ? res.Attributes.userId : null;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return null;
      throw error;
    }
  }

  async addConnection(connectionId: string, userId: string) {
    const ttl = nowSeconds() + CONNECTION_TTL_SECONDS;
    await Promise.all([
      this.db.send(
        new PutCommand({
          TableName: this.table,
          Item: { PK: `CONN#${connectionId}`, SK: 'META', userId, ttl },
        }),
      ),
      this.db.send(
        new PutCommand({
          TableName: this.table,
          Item: { PK: `USER#${userId}`, SK: `CONN#${connectionId}`, connectionId, ttl },
        }),
      ),
    ]);
  }

  async removeConnection(connectionId: string) {
    const res = await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { PK: `CONN#${connectionId}`, SK: 'META' },
        ReturnValues: 'ALL_OLD',
      }),
    );
    const userId = res.Attributes?.userId;
    if (typeof userId === 'string') {
      await this.db.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { PK: `USER#${userId}`, SK: `CONN#${connectionId}` },
        }),
      );
    }
  }

  async removeUserConnection(userId: string, connectionId: string) {
    await Promise.all([
      this.db.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { PK: `CONN#${connectionId}`, SK: 'META' },
        }),
      ),
      this.db.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { PK: `USER#${userId}`, SK: `CONN#${connectionId}` },
        }),
      ),
    ]);
  }

  async listConnectionIds(userId: string): Promise<string[]> {
    const res = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        FilterExpression: '#ttl > :now',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':pk': `USER#${userId}`,
          ':prefix': 'CONN#',
          ':now': nowSeconds(),
        },
      }),
    );
    return (res.Items ?? []).map((i) => String(i.connectionId));
  }
}
