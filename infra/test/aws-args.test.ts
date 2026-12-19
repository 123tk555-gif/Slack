import { describe, expect, it } from 'vitest';
import { awsBaseArgs } from '../lib/aws-args.ts';

describe('aws コマンドのプロファイル', () => {
  it('--profile があれば、それとリージョンを付ける', () => {
    expect(awsBaseArgs(['--profile', 'taskboard'], {})).toEqual([
      '--profile',
      'taskboard',
      '--region',
      'ap-northeast-1',
    ]);
  });

  it('手元で --profile が無ければ止める（別のアカウントに書き込まないため）', () => {
    expect(() => awsBaseArgs([], {})).toThrow('--profile');
    expect(() => awsBaseArgs(['--profile', '--stack'], {})).toThrow('--profile');
  });

  it('GitHub Actions の中では、--profile なしで一時的な権限を使う', () => {
    expect(awsBaseArgs([], { GITHUB_ACTIONS: 'true' })).toEqual(['--region', 'ap-northeast-1']);
  });
});
