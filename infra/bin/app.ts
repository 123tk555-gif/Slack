import { App, Tags } from 'aws-cdk-lib';
import { SlackChatRenderStack } from '../lib/render-stack.ts';
import { SlackChatStack } from '../lib/stack.ts';

/**
 * 社内チャットの本番（東京リージョン）。形は 2 つあり、スタック名で選ぶ（infra フォルダで）。
 *   全部 AWS の形:          npx cdk diff SlackChat --profile <プロファイル>
 *   裏側を Render にした形: npx cdk diff SlackChatRender -c renderApiOrigin=https://<名前>.onrender.com --profile <プロファイル>
 * 予算の通知を作るときだけ -c budgetEmail=<通知先> を付ける。
 * GitHub の OIDC プロバイダーがアカウントにもうあれば -c githubOidcProviderArn=<ARN> を付ける（作り直さない）。
 */
const app = new App();
const budgetEmail = app.node.tryGetContext('budgetEmail') as string | undefined;
new SlackChatStack(app, 'SlackChat', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-northeast-1' },
  ...(budgetEmail ? { budgetEmail } : {}),
  description: '社内専用の Slack 風チャット',
});
// Render の URL が決まっているときだけ作る（決まっていなければ、全部 AWS の形だけを扱う）
const renderApiOrigin = app.node.tryGetContext('renderApiOrigin') as string | undefined;
// 裏側を Render にした形は「検証環境」として使い、GitHub Actions から自動で更新する（githubRepo は cdk.json）
const githubRepo = app.node.tryGetContext('githubRepo') as string | undefined;
const githubOidcProviderArn = app.node.tryGetContext('githubOidcProviderArn') as string | undefined;
if (renderApiOrigin) {
  new SlackChatRenderStack(app, 'SlackChatRender', {
    env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-northeast-1' },
    renderApiOrigin,
    ...(githubRepo ? { githubRepo } : {}),
    ...(githubOidcProviderArn ? { githubOidcProviderArn } : {}),
    description: '社内専用の Slack 風チャット（裏側は Render）',
  });
}
// 同じアカウントのほかのアプリ（tritri・taskboard）と見分けられるように
Tags.of(app).add('app', 'slack-chat');
