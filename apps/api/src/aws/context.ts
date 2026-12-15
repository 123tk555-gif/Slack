import type { Logger } from '../ports.ts';
import { ChatService } from '../service.ts';
import { CognitoIdentity } from './cognito-identity.ts';
import { ConnectionStore } from './connections.ts';
import { DynamoRepository } from './dynamo-repository.ts';
import { ApiGatewayNotifier } from './notifier.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がありません`);
  return value;
}

/** Lambda の中で使う部品一式。環境変数（CDK が設定する）から作る */
export function createAwsContext() {
  const repo = new DynamoRepository(env('TABLE_NAME'));
  const connections = new ConnectionStore(env('CONNECTIONS_TABLE'));
  const service = new ChatService({
    repo,
    notifier: new ApiGatewayNotifier(env('WS_ENDPOINT'), connections),
    identity: new CognitoIdentity(env('USER_POOL_ID')),
    tickets: connections,
  });
  return { repo, connections, service };
}

/** CloudWatch に出すログ。利用者の内容（本文・検索語など）は渡さない */
export const jsonLogger: Logger = {
  error(event, detail) {
    console.error(JSON.stringify({ level: 'error', event, ...detail }));
  },
};
