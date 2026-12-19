/**
 * aws コマンドに付ける、プロファイルとリージョン。
 * 手元では --profile を必ず付けてもらう（うっかり別のアカウントに書き込まないため）。
 * GitHub Actions の中では、OIDC で受け取った一時的な権限を使うので、--profile は要らない
 */
export const REGION = 'ap-northeast-1';

export function awsBaseArgs(argv: string[], env: Record<string, string | undefined>): string[] {
  const at = argv.indexOf('--profile');
  const profile = at >= 0 ? argv[at + 1] : undefined;
  if (profile && !profile.startsWith('--')) return ['--profile', profile, '--region', REGION];
  if (env.GITHUB_ACTIONS === 'true') return ['--region', REGION];
  throw new Error('--profile <AWS のプロファイル名> を付けてください');
}
