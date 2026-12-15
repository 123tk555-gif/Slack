import { randomUUID } from 'node:crypto';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';

/**
 * テスト用。DynamoDB Local（docker compose up dynamodb）がある時だけ使う。
 * 表の形は infra/lib/stack.ts の Main・Connections と同じにすること
 */
export const DYNAMO_ENDPOINT = process.env.DYNAMO_ENDPOINT;

export function localClient(): DynamoDBClient {
  return new DynamoDBClient({
    endpoint: DYNAMO_ENDPOINT,
    region: 'ap-northeast-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
}

const key = (name: string) => ({ AttributeName: name, AttributeType: 'S' as const });

export async function createMainTable(client: DynamoDBClient): Promise<string> {
  const TableName = `main-${randomUUID()}`;
  const gsi = (n: 1 | 2) => ({
    IndexName: `GSI${n}`,
    KeySchema: [
      { AttributeName: `GSI${n}PK`, KeyType: 'HASH' as const },
      { AttributeName: `GSI${n}SK`, KeyType: 'RANGE' as const },
    ],
    Projection: { ProjectionType: 'ALL' as const },
  });
  await client.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK'].map(key),
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [gsi(1), gsi(2)],
    }),
  );
  return TableName;
}

export async function createConnectionsTable(client: DynamoDBClient): Promise<string> {
  const TableName = `conn-${randomUUID()}`;
  await client.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['PK', 'SK'].map(key),
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
    }),
  );
  return TableName;
}
