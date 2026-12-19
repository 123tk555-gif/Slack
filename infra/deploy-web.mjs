// 画面を本番用に作り、S3 に上げて、CloudFront の古い控えを消す。最後に公開後の確かめを流す。
//   node infra/deploy-web.mjs --profile <プロファイル> [--stack SlackChatRender] [--dry-run]
// GitHub Actions の中（検証環境への自動デプロイ）では --profile なしで、一時的な権限を使う。
// 先に `cdk deploy` でスタックを作っておく（出力の値を使う）。--stack を付けなければ、全部 AWS の形（SlackChat）。
// 動いている開発用サーバー（npm run dev）は、先に止めておくこと。
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGION, awsBaseArgs } from './lib/aws-args.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
let awsBase;
try {
  awsBase = awsBaseArgs(args, process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const stackAt = args.indexOf('--stack');
const stackName = stackAt >= 0 ? args[stackAt + 1] : 'SlackChat';
if (stackName !== 'SlackChat' && stackName !== 'SlackChatRender') {
  console.error('--stack は SlackChat か SlackChatRender です');
  process.exit(1);
}
const region = REGION;

function run(cmd, cmdArgs, options = {}) {
  console.log(`$ ${cmd} ${cmdArgs.join(' ')}`);
  return execFileSync(cmd, cmdArgs, {
    cwd: root,
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    // Windows の npm は npm.cmd なので、シェルを通して呼ぶ
    shell: process.platform === 'win32' && cmd === 'npm',
  });
}

/** 書き込む操作。--dry-run なら表示だけ */
function write(cmd, cmdArgs) {
  if (dryRun) console.log(`（試しなので実行しない） $ ${cmd} ${cmdArgs.join(' ')}`);
  else run(cmd, cmdArgs);
}

const aws = (cmdArgs) => [...awsBase, ...cmdArgs];

// 1. スタックの出力を読む
const stacks = JSON.parse(
  run('aws', aws(['cloudformation', 'describe-stacks', '--stack-name', stackName]), {
    capture: true,
  }),
);
const outputs = Object.fromEntries(
  (stacks.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
);
for (const name of [
  'ApiUrl',
  'WsUrl',
  'UserPoolId',
  'UserPoolClientId',
  'SiteBucket',
  'DistributionId',
  'SiteUrl',
]) {
  if (!outputs[name]) {
    console.error(`スタックの出力 ${name} がありません。先に cdk deploy を実行してください`);
    process.exit(1);
  }
}

// 2. 画面を作り、つなぐ先の設定（config.json）を置く。どれも公開されて構わない値
run('npm', ['run', 'build', '-w', '@chat/web']);
const dist = join(root, 'apps', 'web', 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error(`画面のファイルが見つかりません: ${dist}`);
  process.exit(1);
}
const config = {
  authMode: 'cognito',
  apiUrl: outputs.ApiUrl,
  wsUrl: outputs.WsUrl,
  region,
  userPoolId: outputs.UserPoolId,
  userPoolClientId: outputs.UserPoolClientId,
};
writeFileSync(join(dist, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
console.log('config.json を書きました');

// 3. 上げる。名前に版の入ったファイル（assets）は長く控え、HTML と設定は毎回確かめさせる
const bucket = `s3://${outputs.SiteBucket}`;
write(
  'aws',
  aws([
    's3',
    'sync',
    join(dist, 'assets'),
    `${bucket}/assets`,
    '--cache-control',
    'public,max-age=31536000,immutable',
  ]),
);
write(
  'aws',
  aws([
    's3',
    'sync',
    dist,
    bucket,
    '--delete',
    '--exclude',
    'assets/*',
    '--cache-control',
    'no-cache',
  ]),
);
write(
  'aws',
  aws([
    'cloudfront',
    'create-invalidation',
    '--distribution-id',
    outputs.DistributionId,
    '--paths',
    '/*',
  ]),
);

console.log(`\n${dryRun ? '（試し）' : '公開しました'}: ${outputs.SiteUrl}`);

// 4. 公開の後の確かめ（読むだけ）。不合格なら、このスクリプトも失敗で終わる
if (!dryRun) {
  console.log('\n公開の後の確かめ:');
  run('npm', [
    'run',
    'smoke',
    '-w',
    '@chat/infra',
    '--',
    // 手元なら同じ --profile を渡す（GitHub Actions の中では何も付けない）
    ...awsBase.slice(0, awsBase.indexOf('--region')),
    '--stack',
    stackName,
  ]);
}
