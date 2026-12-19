import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { SlackChatRenderStack, parseRenderOrigin } from '../lib/render-stack.ts';

const RENDER = 'https://slack-chat-api.onrender.com';
let template: Template;

beforeAll(() => {
  const app = new App();
  const stack = new SlackChatRenderStack(app, 'TestRender', {
    env: { account: '123456789012', region: 'ap-northeast-1' },
    renderApiOrigin: RENDER,
  });
  template = Template.fromStack(stack);
});

describe('SlackChatRenderStack（裏側を Render にした形）', () => {
  it('API・リアルタイム・データの部品は AWS に作らない（Render に置く）', () => {
    for (const type of [
      'AWS::Lambda::Function',
      'AWS::ApiGatewayV2::Api',
      'AWS::DynamoDB::Table',
    ]) {
      // S3 の中身を消すための CDK の部品（Lambda）だけは許す
      const found = Object.values(template.findResources(type)).filter(
        (r) => !JSON.stringify(r).includes('AutoDeleteObjects'),
      );
      expect(found, type).toHaveLength(0);
    }
  });

  it('ログインは全部 AWS の形と同じ（招待だけ・ユーザーID でログイン・消しても残る）', () => {
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
        AliasAttributes: ['preferred_username'],
        DeletionProtection: 'ACTIVE',
      }),
    });
  });

  it('画面がつないでよい先は、Render と Cognito だけ', () => {
    const policies = template.findResources('AWS::CloudFront::ResponseHeadersPolicy');
    const csp = JSON.stringify(policies);
    expect(csp).toContain(`connect-src 'self' ${RENDER} wss://slack-chat-api.onrender.com`);
    expect(csp).toContain('https://cognito-idp.ap-northeast-1.amazonaws.com');
    expect(csp).not.toContain('execute-api');
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('Render 用の IAM ユーザーは、このユーザープールへの 5 つの操作しかできない', () => {
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p).includes('RenderApi'),
    );
    expect(policies).toHaveLength(1);
    const statements = (
      policies[0] as {
        Properties: { PolicyDocument: { Statement: { Action: string[]; Resource: unknown }[] } };
      }
    ).Properties.PolicyDocument.Statement;
    expect(statements).toHaveLength(1);
    expect([...statements[0]!.Action].sort()).toEqual([
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
      'cognito-idp:AdminUserGlobalSignOut',
    ]);
    expect(JSON.stringify(statements[0]!.Resource)).toContain('Users');
  });

  it('アクセスキーは作らない（出力やテンプレートにキーを残さない）', () => {
    template.resourceCountIs('AWS::IAM::AccessKey', 0);
    template.resourceCountIs('AWS::SecretsManager::Secret', 0);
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

  it('画面の設定に要る値（API・WebSocket の URL）を出力する', () => {
    template.hasOutput('ApiUrl', { Value: `${RENDER}/api` });
    template.hasOutput('WsUrl', { Value: 'wss://slack-chat-api.onrender.com/ws' });
  });

  it('Render の URL は https で、パスを含まない形だけ受け付ける', () => {
    expect(parseRenderOrigin(`${RENDER}/`)).toBe(RENDER);
    expect(() => parseRenderOrigin(undefined)).toThrow();
    expect(() => parseRenderOrigin('http://slack-chat-api.onrender.com')).toThrow();
    expect(() => parseRenderOrigin(`${RENDER}/api`)).toThrow();
  });
});
