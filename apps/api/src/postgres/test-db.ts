import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresRepository } from './repository.ts';

/**
 * テスト用。PostgreSQL（docker compose up postgres）がある時だけ使う。
 *   POSTGRES_URL=postgres://chat:local@localhost:55432/chat npm test
 * テストごとに別のスキーマ（表の置き場）を作るので、テストどうしが混ざらない
 */
export const POSTGRES_URL = process.env.POSTGRES_URL;

const pools: pg.Pool[] = [];
const schemas: string[] = [];

export async function createTestPool(): Promise<pg.Pool> {
  const schema = `t_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: POSTGRES_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  schemas.push(schema);

  const pool = new pg.Pool({
    connectionString: POSTGRES_URL,
    max: 4,
    idleTimeoutMillis: 1_000,
    options: `-c search_path=${schema}`,
  });
  pools.push(pool);
  await PostgresRepository.migrate(pool);
  return pool;
}

export async function createTestRepository(): Promise<PostgresRepository> {
  return new PostgresRepository(await createTestPool());
}

/** テストの終わりに、作ったスキーマと接続を片付ける */
export async function closeTestPools(): Promise<void> {
  await Promise.all(pools.splice(0).map((p) => p.end()));
  if (schemas.length === 0) return;
  const admin = new pg.Pool({ connectionString: POSTGRES_URL, max: 1 });
  for (const schema of schemas.splice(0)) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
}
