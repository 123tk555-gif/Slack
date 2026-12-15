import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleApiEntry } from '../lib/stack.ts';

describe('bundleApiEntry', () => {
  it.each(['http-handler.ts', 'ws-handler.ts'])(
    '%s を、require の使える ESM にまとめる',
    (entry) => {
      const out = mkdtempSync(join(tmpdir(), 'bundle-'));
      bundleApiEntry(entry, out);
      const code = readFileSync(join(out, 'index.mjs'), 'utf8');
      expect(
        code.startsWith(
          'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
        ),
      ).toBe(true);
      expect(code).toMatch(/export\s*\{[^}]*handler/);
      // AWS SDK は実行環境のものを使い、まとめに含めない
      expect(code).toContain('@aws-sdk/client-dynamodb');
    },
  );
});
