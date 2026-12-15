/**
 * 公開した直後に一度だけ、最初の管理者と #general を作る（AWS に書き込む）。
 *   npm run bootstrap-admin -w @chat/api -- --profile <p> --email <管理者のメール> --name <表示名>
 * Cognito から管理者へ、仮パスワードのメールが届く。
 */
import { execFileSync } from 'node:child_process';
import { CognitoIdentity } from './cognito-identity.ts';
import { DynamoRepository } from './dynamo-repository.ts';
import { ChatService } from '../service.ts';
import { MemoryTicketStore } from '../memory-tickets.ts';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const profile = arg('profile');
const email = arg('email');
const displayName = arg('name');
if (!profile || !email || !displayName) {
  console.error('使い方: --profile <AWS のプロファイル> --email <メール> --name <表示名>');
  process.exit(1);
}
process.env.AWS_PROFILE = profile;
process.env.AWS_REGION ??= 'ap-northeast-1';

const stack = JSON.parse(
  execFileSync(
    'aws',
    [
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      'SlackChat',
      '--profile',
      profile,
      '--region',
      process.env.AWS_REGION,
    ],
    { encoding: 'utf8' },
  ),
) as { Stacks: { Outputs: { OutputKey: string; OutputValue: string }[] }[] };
const outputs = Object.fromEntries(
  (stack.Stacks[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
);

const service = new ChatService({
  repo: new DynamoRepository(outputs.TableName!),
  notifier: { notify: async () => {}, disconnect: async () => {} },
  identity: new CognitoIdentity(outputs.UserPoolId!),
  tickets: new MemoryTicketStore(),
});
const { user, general } = await service.bootstrap({ email, displayName });
console.log(`管理者: ${user.displayName}（${user.role}）／ #${general.name} を用意しました`);
console.log('仮パスワードは Cognito からメールで届きます（すでにいた場合は届きません）');
