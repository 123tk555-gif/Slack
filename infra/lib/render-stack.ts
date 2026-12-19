import { CfnOutput, aws_iam as iam, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { COGNITO_ADMIN_ACTIONS, chatUserPool, contentSecurityPolicy, website } from './shared.ts';

export interface SlackChatRenderStackProps extends StackProps {
  /** Render の Web サービスの URL（例 https://slack-chat-api.onrender.com）。画面がつないでよい先になる */
  renderApiOrigin: string;
}

/** https://〜 の形で、パスを含まないこと（CSP と config.json にそのまま使う） */
export function parseRenderOrigin(value: string | undefined): string {
  if (!value) {
    throw new Error('-c renderApiOrigin=https://<名前>.onrender.com を付けてください');
  }
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`renderApiOrigin は https://〜 の形で、パスを付けないでください: ${value}`);
  }
  return url.origin;
}

/**
 * 「裏側を Render にした形」の AWS 側（東京リージョン）。
 * 画面: S3 + CloudFront / ログイン: Cognito / Render から Cognito を呼ぶための IAM ユーザー。
 * API・リアルタイム・データ（PostgreSQL）は Render に置くので、Lambda・API Gateway・DynamoDB は作らない
 */
export class SlackChatRenderStack extends Stack {
  constructor(scope: Construct, id: string, props: SlackChatRenderStackProps) {
    super(scope, id, props);
    const renderOrigin = parseRenderOrigin(props.renderApiOrigin);
    const renderWs = renderOrigin.replace(/^https:/, 'wss:');

    const web = website(this);
    const webOrigin = `https://${web.distribution.distributionDomainName}`;
    const { userPool, client } = chatUserPool(this, webOrigin);

    // 画面がつないでよい先は、Render の API・WebSocket と Cognito だけ
    web.setContentSecurityPolicy(
      contentSecurityPolicy(
        `'self' ${renderOrigin} ${renderWs} https://cognito-idp.${this.region}.amazonaws.com`,
      ),
    );

    // Render のサーバーが、招待・停止・削除のときに Cognito を呼ぶためのユーザー。
    // できるのは、このユーザープールへの 5 つの操作だけ。
    // アクセスキーはここでは作らない（出力やログにキーが残らないよう、AWS の画面で作って Render に直接入れる）
    const renderUser = new iam.User(this, 'RenderApi');
    renderUser.addToPolicy(
      new iam.PolicyStatement({
        actions: COGNITO_ADMIN_ACTIONS,
        resources: [userPool.userPoolArn],
      }),
    );

    // ---- 画面と Render の設定に要る値（どれも公開されて構わない値） ----
    new CfnOutput(this, 'SiteUrl', { value: webOrigin });
    new CfnOutput(this, 'ApiUrl', { value: `${renderOrigin}/api` });
    new CfnOutput(this, 'WsUrl', { value: `${renderWs}/ws` });
    new CfnOutput(this, 'RenderOrigin', { value: renderOrigin });
    new CfnOutput(this, 'HealthUrl', { value: `${renderOrigin}/health` });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'SiteBucket', { value: web.site.bucketName });
    new CfnOutput(this, 'DistributionId', { value: web.distribution.distributionId });
    new CfnOutput(this, 'RenderIamUser', { value: renderUser.userName });
  }
}
