import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { SlackChatStack } from '../lib/stack.ts';

let template: Template;

beforeAll(() => {
  const app = new App();
  const stack = new SlackChatStack(app, 'Test', {
    env: { account: '123456789012', region: 'ap-northeast-1' },
  });
  template = Template.fromStack(stack);
});

describe('SlackChatStack', () => {
  it('自分で登録する入口がない（招待だけ）', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
    });
  });

  it('ログインはユーザーID（preferred_username）で、メールアドレスでは入れない', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AliasAttributes: ['preferred_username'],
      UsernameAttributes: Match.absent(),
      UsernameConfiguration: { CaseSensitive: false },
    });
  });

  it('利用者とメッセージのデータは、スタックを消しても残る', () => {
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({ DeletionProtection: 'ACTIVE' }),
    });
    template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        DeletionProtectionEnabled: true,
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      }),
    });
  });

  it('API のルートは ANY を使わず、/health 以外はログインが要る', () => {
    const routes = template.findResources('AWS::ApiGatewayV2::Route');
    const http = Object.values(routes)
      .map(
        (r) =>
          (r as { Properties: unknown }).Properties as {
            RouteKey: string;
            AuthorizationType?: string;
          },
      )
      .filter((p) => !p.RouteKey.startsWith('$'));
    expect(http.map((r) => r.RouteKey.split(' ')[0])).not.toContain('ANY');
    for (const route of http) {
      const expected = route.RouteKey === 'GET /health' ? 'NONE' : 'JWT';
      expect([route.RouteKey, route.AuthorizationType]).toEqual([route.RouteKey, expected]);
    }
  });

  it('画面に安全のヘッダーが付き、つないでよい先が限られている', () => {
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          StrictTransportSecurity: Match.anyValue(),
          FrameOptions: { FrameOption: 'DENY', Override: true },
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp(
              "connect-src 'self' https://\\*\\.execute-api\\.ap-northeast-1\\.amazonaws\\.com",
            ),
          }),
        }),
      }),
    });
  });

  it('S3 は公開しない', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
  });

  it('予算の通知は、指定したときだけ作る', () => {
    template.resourceCountIs('AWS::Budgets::Budget', 0);
  });

  it('Cognito の権限は、招待・削除・停止と再開・ログインの取り消しだけ', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const actions = JSON.stringify(policies).match(/cognito-idp:[A-Za-z]+/g) ?? [];
    expect([...new Set(actions)].sort()).toEqual([
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
      'cognito-idp:AdminUserGlobalSignOut',
    ]);
  });
});
