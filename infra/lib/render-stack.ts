import { CfnOutput, Duration, aws_iam as iam, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { COGNITO_ADMIN_ACTIONS, chatUserPool, contentSecurityPolicy, website } from './shared.ts';

export interface SlackChatRenderStackProps extends StackProps {
  /** Render の Web サービスの URL（例 https://slack-chat-api.onrender.com）。画面がつないでよい先になる */
  renderApiOrigin: string;
  /**
   * 検証環境への自動デプロイに使う GitHub のリポジトリ（例 owner/Slack）。
   * あれば、そのリポジトリの staging 環境の GitHub Actions だけが使える役割を作る
   */
  githubRepo?: string;
  /**
   * このアカウントに GitHub の OIDC プロバイダーがもうあれば、その ARN（ほかのアプリと共有し、作り直さない）。
   * 無ければ、このスタックで作る
   */
  githubOidcProviderArn?: string;
}

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com';

/** owner/name の形であること */
export function parseGithubRepo(value: string): string {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`githubRepo は owner/name の形にしてください: ${value}`);
  }
  return value;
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

    // ---- 検証環境への自動デプロイ（GitHub Actions）が使う役割 ----
    // 鍵は作らない。GitHub が発行する一時的な身分証（OIDC）を、このリポジトリの staging 環境に限って受け付ける。
    // できるのは、スタックの出力を読む・画面のファイルを置き換える・CloudFront の控えを消す、だけ
    if (props.githubRepo) {
      const repo = parseGithubRepo(props.githubRepo);
      const provider = props.githubOidcProviderArn
        ? iam.OidcProviderNative.fromOidcProviderArn(
            this,
            'GitHubOidc',
            props.githubOidcProviderArn,
          )
        : new iam.OidcProviderNative(this, 'GitHubOidc', {
            url: `https://${GITHUB_OIDC_HOST}`,
            clientIds: ['sts.amazonaws.com'],
          });
      const deployRole = new iam.Role(this, 'GitHubDeploy', {
        // IAM の説明に日本語は使えない（CloudFormation が受け付けない）
        description: 'Deploys the staging web from GitHub Actions (staging environment only)',
        maxSessionDuration: Duration.hours(1),
        assumedBy: new iam.OpenIdConnectPrincipal(provider, {
          StringEquals: {
            [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com',
            [`${GITHUB_OIDC_HOST}:sub`]: `repo:${repo}:environment:staging`,
          },
        }),
      });
      deployRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cloudformation:DescribeStacks'],
          resources: [this.stackId],
        }),
      );
      deployRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:ListBucket'],
          resources: [web.site.bucketArn],
        }),
      );
      deployRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
          resources: [web.site.arnForObjects('*')],
        }),
      );
      deployRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cloudfront:CreateInvalidation'],
          resources: [
            `arn:aws:cloudfront::${this.account}:distribution/${web.distribution.distributionId}`,
          ],
        }),
      );
      new CfnOutput(this, 'GitHubDeployRoleArn', { value: deployRole.roleArn });
    }
  }
}
