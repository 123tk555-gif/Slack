import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AssetHashType,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_authorizers as authorizers,
  aws_budgets as budgets,
  CfnOutput,
  aws_cloudfront as cloudfront,
  aws_cognito as cognito,
  DockerImage,
  Duration,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_apigatewayv2_integrations as integrations,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_cloudfront_origins as origins,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_s3 as s3,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { buildSync } from 'esbuild';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const apiDir = join(repoRoot, 'apps', 'api');

/**
 * Lambda の入口（apps/api/src/aws/…）を 1 つのファイルにまとめる。
 * CDK のまとめ機能は Windows でつまずくことがあるので、esbuild を直接呼ぶ。
 * AWS SDK は Lambda の実行環境に入っているので、まとめに含めない。
 */
export function bundleApiEntry(entry: string, outputDir: string): void {
  buildSync({
    entryPoints: [join(apiDir, 'src', 'aws', entry)],
    outfile: join(outputDir, 'index.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    minify: true,
    sourcemap: true,
    external: ['@aws-sdk/*'],
    logLevel: 'warning',
    // まとめた ESM の中で、CommonJS の部品が require を使えるようにする
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });
}

function apiCode(entry: string): lambda.Code {
  return lambda.Code.fromAsset(apiDir, {
    // まとめた結果で変わったかを判断する（packages/shared の変更も拾える）
    assetHashType: AssetHashType.OUTPUT,
    bundling: {
      image: DockerImage.fromRegistry('unused'),
      // CDK は同じ設定のまとめを使い回すので、入口を設定に含めて別物にする
      command: ['bundle', entry],
      local: {
        tryBundle(outputDir) {
          bundleApiEntry(entry, outputDir);
          return true;
        },
      },
    },
  });
}

export interface SlackChatStackProps extends StackProps {
  /** 予算の通知の送り先。無ければ作らない（同じアカウントに、アカウント全体の予算がすでにある） */
  budgetEmail?: string;
}

/**
 * 社内専用チャットの本番一式（東京リージョン）。
 * 画面: S3 + CloudFront / API: HTTP API + Lambda / リアルタイム: WebSocket API + Lambda
 * ログイン: Cognito（管理者の招待だけ） / データ: DynamoDB（Main と Connections）
 */
export class SlackChatStack extends Stack {
  constructor(scope: Construct, id: string, props: SlackChatStackProps = {}) {
    super(scope, id, props);

    // ---- データ ----
    // メッセージなど。スタックを消しても残し、間違えて消せないようにし、復元用のバックアップも取る
    const main = new dynamodb.Table(this, 'Main', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // 操作の記録（監査ログ）は 1 年で自動で消す（ttl のある項目だけが対象）
      timeToLiveAttribute: 'ttl',
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    for (const n of [1, 2]) {
      main.addGlobalSecondaryIndex({
        indexName: `GSI${n}`,
        partitionKey: { name: `GSI${n}PK`, type: dynamodb.AttributeType.STRING },
        sortKey: { name: `GSI${n}SK`, type: dynamodb.AttributeType.STRING },
        projectionType: dynamodb.ProjectionType.ALL,
      });
    }
    // 接続とチケット。期限（ttl）が来たら自動で消える。消えても困らないので、スタックと一緒に消す
    const connections = new dynamodb.Table(this, 'Connections', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ---- 画面の配信 ----
    const web = this.website();
    const webOrigin = `https://${web.distribution.distributionDomainName}`;

    // ---- ログイン ----
    // 社内専用（電気通信事業法の届出が要らない前提）を守るため、自分で登録する入口は作らない。
    // Cognito 上の名前（username）は招待コード。本人は初回ログインでユーザーID（preferred_username）を決め、
    // 次からはそれでログインする。メールアドレスは招待メールの送り先で、ログインには使わない。
    // ※ ログインに使う項目は、作ったあとから変えられない
    const userPool = new cognito.UserPool(this, 'Users', {
      featurePlan: cognito.FeaturePlan.LITE,
      selfSignUpEnabled: false,
      signInAliases: { username: true, preferredUsername: true },
      signInCaseSensitive: false,
      standardAttributes: {
        email: { required: true, mutable: true },
        preferredUsername: { required: false, mutable: true },
      },
      // 画面の確認（MIN_PASSWORD_LENGTH）と合わせる: 8 文字以上、文字の種類は問わない
      passwordPolicy: {
        minLength: 8,
        requireLowercase: false,
        requireUppercase: false,
        requireDigits: false,
        requireSymbols: false,
        tempPasswordValidity: Duration.days(7),
      },
      accountRecovery: cognito.AccountRecovery.NONE,
      userInvitation: {
        emailSubject: '社内チャットへの招待',
        emailBody: [
          '社内チャットに招待されました。',
          '',
          `ログイン画面: ${webOrigin}`,
          '招待コード: {username}',
          '仮パスワード: {####}',
          '',
          '初めてのログインでは、ユーザーID の欄に招待コードを入れてください。',
          'そのあと、次から使うご自分のユーザーID とパスワードを決めます。仮パスワードの期限は 7 日です。',
          '心当たりがなければ、このメールは捨ててください。',
        ].join('<br>'),
      },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const client = userPool.addClient('Web', {
      generateSecret: false,
      // パスワードは SRP で確かめ、そのものは送らない
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    // ---- リアルタイム（WebSocket） ----
    const wsApi = new apigw.WebSocketApi(this, 'Ws');
    // 接続の URL にチケットが入るので、アクセスログは取らない
    const wsStage = new apigw.WebSocketStage(this, 'WsStage', {
      webSocketApi: wsApi,
      stageName: 'prod',
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });

    // ---- Lambda ----
    const environment = {
      TABLE_NAME: main.tableName,
      CONNECTIONS_TABLE: connections.tableName,
      WS_ENDPOINT: wsStage.callbackUrl,
      USER_POOL_ID: userPool.userPoolId,
      WEB_ORIGIN: webOrigin,
      NODE_OPTIONS: '--enable-source-maps',
    };
    const fn = (id: string, entry: string, timeout: Duration) =>
      new lambda.Function(this, id, {
        code: apiCode(entry),
        handler: 'index.handler',
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 1024,
        timeout,
        environment,
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      });
    // API Gateway HTTP API の上限は 30 秒。それより少し短くする
    const apiFn = fn('ApiFn', 'http-handler.ts', Duration.seconds(29));
    const wsFn = fn('WsFn', 'ws-handler.ts', Duration.seconds(10));

    main.grantReadWriteData(apiFn);
    connections.grantReadWriteData(apiFn);
    // 配信と、停止・削除した人の接続を切るのに使う
    wsApi.grantManageConnections(apiFn);
    // 招待・削除・一時停止と再開（止めるときはログインも取り消す）だけ。ほかの Cognito の操作はさせない
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'cognito-idp:AdminCreateUser',
          'cognito-idp:AdminDeleteUser',
          'cognito-idp:AdminDisableUser',
          'cognito-idp:AdminEnableUser',
          'cognito-idp:AdminUserGlobalSignOut',
        ],
        resources: [userPool.userPoolArn],
      }),
    );
    main.grantReadData(wsFn);
    connections.grantReadWriteData(wsFn);

    const wsIntegration = new integrations.WebSocketLambdaIntegration('WsIntegration', wsFn);
    wsApi.addRoute('$connect', { integration: wsIntegration });
    wsApi.addRoute('$disconnect', { integration: wsIntegration });
    wsApi.addRoute('$default', { integration: wsIntegration });

    // ---- API（HTTP API） ----
    const httpApi = new apigw.HttpApi(this, 'Api', {
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [webOrigin],
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
          apigw.CorsHttpMethod.PATCH,
          apigw.CorsHttpMethod.DELETE,
        ],
        maxAge: Duration.minutes(10),
      },
    });
    const apiStage = httpApi.addStage('DefaultStage', {
      stageName: '$default',
      autoDeploy: true,
      // 使いすぎを防ぐ上限。実際の上限は、アカウントの Lambda の同時に動ける数でも決まる
      throttle: { rateLimit: 100, burstLimit: 200 },
    });
    const apiIntegration = new integrations.HttpLambdaIntegration('ApiIntegration', apiFn);
    const jwt = new authorizers.HttpJwtAuthorizer(
      'Cognito',
      `https://cognito-idp.${this.region}.amazonaws.com/${userPool.userPoolId}`,
      { jwtAudience: [client.userPoolClientId] },
    );
    // ANY にすると、ブラウザの下見（OPTIONS）まで JWT の確認に回って 401 になる。
    // 使う種類だけを並べ、OPTIONS は corsPreflight で API Gateway に答えさせる
    httpApi.addRoutes({
      path: '/{proxy+}',
      methods: [
        apigw.HttpMethod.GET,
        apigw.HttpMethod.POST,
        apigw.HttpMethod.PATCH,
        apigw.HttpMethod.DELETE,
      ],
      integration: apiIntegration,
      authorizer: jwt,
    });
    // 公開後の確かめ用（ログインなしで Lambda まで届くかだけ）
    httpApi.addRoutes({
      path: '/health',
      methods: [apigw.HttpMethod.GET],
      integration: apiIntegration,
    });

    const apiUrl = apiStage.url.replace(/\/$/, '');

    // ---- 画面の安全のヘッダー（つないでよい先を、東京の API Gateway と Cognito に限る） ----
    // API の URL そのものを書くと「画面 → API → 画面（CORS）」の循環になるので、範囲で書く
    const gateway = `*.execute-api.${this.region}.amazonaws.com`;
    web.setContentSecurityPolicy(
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        `connect-src 'self' https://${gateway} wss://${gateway} https://cognito-idp.${this.region}.amazonaws.com`,
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "object-src 'none'",
      ].join('; '),
    );

    // ---- 予算の通知（指定したときだけ） ----
    if (props.budgetEmail) {
      const to = [{ address: props.budgetEmail, subscriptionType: 'EMAIL' }];
      new budgets.CfnBudget(this, 'Budget', {
        budget: {
          budgetName: 'monthly-slack-chat',
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: 5, unit: 'USD' },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: 'ACTUAL',
              comparisonOperator: 'GREATER_THAN',
              threshold: 80,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: to,
          },
          {
            notification: {
              notificationType: 'FORECASTED',
              comparisonOperator: 'GREATER_THAN',
              threshold: 100,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: to,
          },
        ],
      });
    }

    // ---- 画面を作る・確かめるのに要る値（どれも公開されて構わない値） ----
    new CfnOutput(this, 'SiteUrl', { value: webOrigin });
    new CfnOutput(this, 'ApiUrl', { value: apiUrl });
    new CfnOutput(this, 'WsUrl', { value: wsStage.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'SiteBucket', { value: web.site.bucketName });
    new CfnOutput(this, 'DistributionId', { value: web.distribution.distributionId });
    new CfnOutput(this, 'TableName', { value: main.tableName });
  }

  /** 画面の配信（S3 は非公開、CloudFront からだけ読める） */
  private website() {
    const site = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(730),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        // 中身は API の URL が決まってから入れる（setContentSecurityPolicy）
        contentSecurityPolicy: { contentSecurityPolicy: "default-src 'self'", override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          // 社内専用なので、検索エンジンに載せない
          { header: 'X-Robots-Tag', value: 'noindex, nofollow', override: true },
        ],
      },
    });
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
      },
      // 画面の中の URL はファイルが無いので、index.html を返して画面側で開く
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.seconds(0),
      })),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
    });
    const setContentSecurityPolicy = (policy: string) => {
      const cfn = headers.node.defaultChild as cloudfront.CfnResponseHeadersPolicy;
      cfn.addPropertyOverride(
        'ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy',
        policy,
      );
    };
    return { site, distribution, setContentSecurityPolicy };
  }
}
