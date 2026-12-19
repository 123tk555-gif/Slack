/**
 * Render のサーバーが、指定したコミットの版に入れ替わるまで待つ（読むだけ）。
 *   npm run wait-render -w @chat/infra -- --commit <コミット> [--profile <プロファイル>] [--minutes 20]
 * 死活確認の URL は、SlackChatRender スタックの出力 HealthUrl から読む。
 * 上限まで待っても入れ替わらなければ、失敗（終了コード 1）で終わる。
 */
import { execFileSync } from 'node:child_process';
import { awsBaseArgs } from '../lib/aws-args.ts';
import { waitForCommit } from '../lib/wait-render.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const commit = option('--commit');
if (!commit || !/^[0-9a-f]{7,40}$/i.test(commit)) {
  console.error('--commit <コミットの SHA> を付けてください');
  process.exit(1);
}
const minutes = Number(option('--minutes') ?? '20');

let awsBase: string[];
try {
  awsBase = awsBaseArgs(args, process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const stack = JSON.parse(
  execFileSync(
    'aws',
    [...awsBase, 'cloudformation', 'describe-stacks', '--stack-name', 'SlackChatRender'],
    { encoding: 'utf8' },
  ),
) as { Stacks: { Outputs?: { OutputKey: string; OutputValue: string }[] }[] };
const healthUrl = stack.Stacks[0]?.Outputs?.find((o) => o.OutputKey === 'HealthUrl')?.OutputValue;
if (!healthUrl) {
  console.error('スタックの出力 HealthUrl がありません');
  process.exit(1);
}

console.log(`${healthUrl} が ${commit.slice(0, 7)} の版になるまで、最大 ${minutes} 分待ちます`);
const ok = await waitForCommit(commit, {
  timeoutMs: minutes * 60_000,
  intervalMs: 15_000,
  fetchHealth: async () => {
    // 寝ているサーバーが起きるのを待てるよう、1 回あたり 90 秒まで待つ
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(90_000) });
    return { status: res.status, body: await res.text() };
  },
  log: (message) => console.log(message),
});
console.log(ok ? '新しい版に入れ替わりました' : `${minutes} 分待っても入れ替わりませんでした`);
process.exit(ok ? 0 : 1);
