import { defineProject } from 'vitest/config';

export default defineProject({
  // CDK の組み立て（Lambda のまとめを含む）は時間がかかる
  test: { name: 'infra', environment: 'node', testTimeout: 120_000, hookTimeout: 120_000 },
});
