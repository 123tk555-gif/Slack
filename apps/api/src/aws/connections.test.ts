import { describe, expect, it } from 'vitest';
import { ConnectionStore } from './connections.ts';
import { DYNAMO_ENDPOINT, createConnectionsTable, localClient } from './test-tables.ts';

describe.skipIf(!DYNAMO_ENDPOINT)('ConnectionStore（DynamoDB Local）', () => {
  const store = async () => {
    const client = localClient();
    return new ConnectionStore(await createConnectionsTable(client), client);
  };

  it('チケットは一度だけ使え、不正な形のものは調べずに断る', async () => {
    const s = await store();
    const ticket = await s.issue('u1');
    expect(await s.consume(ticket)).toBe('u1');
    expect(await s.consume(ticket)).toBeNull();
    expect(await s.consume('x')).toBeNull();
  });

  it('接続を利用者ごとに引け、切断で消える', async () => {
    const s = await store();
    await s.addConnection('c1', 'u1');
    await s.addConnection('c2', 'u1');
    expect((await s.listConnectionIds('u1')).sort()).toEqual(['c1', 'c2']);
    await s.removeConnection('c1');
    expect(await s.listConnectionIds('u1')).toEqual(['c2']);
  });
});
