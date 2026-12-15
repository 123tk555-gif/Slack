import { App, Tags } from 'aws-cdk-lib';
import { SlackChatStack } from '../lib/stack.ts';

/**
 * 社内チャットの本番（東京リージョン）。
 *   npx cdk diff --profile <プロファイル>   （infra フォルダで）
 * 予算の通知を作るときだけ -c budgetEmail=<通知先> を付ける。
 */
const app = new App();
const budgetEmail = app.node.tryGetContext('budgetEmail') as string | undefined;
new SlackChatStack(app, 'SlackChat', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-northeast-1' },
  ...(budgetEmail ? { budgetEmail } : {}),
  description: '社内専用の Slack 風チャット',
});
// 同じアカウントのほかのアプリ（tritri・taskboard）と見分けられるように
Tags.of(app).add('app', 'slack-chat');
