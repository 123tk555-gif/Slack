/**
 * 公開の後の確かめを流す（読むだけ）。
 *   npm run smoke -w @chat/infra -- --profile <プロファイル> [--stack SlackChatRender]
 * スタックを指定しなければ、全部 AWS の形（SlackChat）を確かめる。
 * 1 つでも不合格なら、失敗（終了コード 1）で終わる。
 */
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { runSmoke, type Probe, type SmokeOutputs } from '../lib/smoke.ts';

const args = process.argv.slice(2);
const profile = args[args.indexOf('--profile') + 1];
if (!args.includes('--profile') || !profile) {
  console.error('--profile <AWS のプロファイル名> を付けてください');
  process.exit(1);
}

const stackAt = args.indexOf('--stack');
const stackName = stackAt >= 0 ? args[stackAt + 1] : 'SlackChat';
if (stackName !== 'SlackChat' && stackName !== 'SlackChatRender') {
  console.error('--stack は SlackChat か SlackChatRender です');
  process.exit(1);
}

const stack = JSON.parse(
  execFileSync(
    'aws',
    [
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      stackName,
      '--profile',
      profile,
      '--region',
      'ap-northeast-1',
    ],
    { encoding: 'utf8' },
  ),
) as { Stacks: { Outputs: { OutputKey: string; OutputValue: string }[] }[] };
const outputs = Object.fromEntries(
  (stack.Stacks[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
) as unknown as SmokeOutputs;

const probe: Probe = {
  async http(req) {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    return { status: res.status, headers, body: await res.text() };
  },
  wsHandshake(url, origin) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { origin });
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.on('error', reject);
    });
  },
};

const results = await runSmoke(outputs, probe);
for (const r of results)
  console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} 件が不合格です` : `\nすべて合格（${results.length} 件）`);
process.exit(failed ? 1 : 0);
