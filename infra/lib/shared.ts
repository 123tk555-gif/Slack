/**
 * 「全部 AWS の形」（stack.ts）と「裏側を Render にした形」（render-stack.ts）で共通の部品。
 * 部品の名前（Site・Cdn・Users など）は、どちらのスタックでも同じにしている
 */
import {
  aws_cloudfront as cloudfront,
  aws_cognito as cognito,
  Duration,
  aws_cloudfront_origins as origins,
  RemovalPolicy,
  aws_s3 as s3,
  type Stack,
} from 'aws-cdk-lib';

/** 画面の配信（S3 は非公開、CloudFront からだけ読める） */
export function website(stack: Stack) {
  const site = new s3.Bucket(stack, 'Site', {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    encryption: s3.BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    removalPolicy: RemovalPolicy.DESTROY,
    autoDeleteObjects: true,
  });
  const headers = new cloudfront.ResponseHeadersPolicy(stack, 'SecurityHeaders', {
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
  const distribution = new cloudfront.Distribution(stack, 'Cdn', {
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

/** 画面の安全のヘッダー（CSP）。connectSrc は画面からつないでよい先 */
export function contentSecurityPolicy(connectSrc: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${connectSrc}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * ログイン（Cognito）。
 * 社内専用（電気通信事業法の届出が要らない前提）を守るため、自分で登録する入口は作らない。
 * Cognito 上の名前（username）は招待コード。本人は初回ログインでユーザーID（preferred_username）を決め、
 * 次からはそれでログインする。メールアドレスは招待メールの送り先で、ログインには使わない。
 * ※ ログインに使う項目は、作ったあとから変えられない
 */
export function chatUserPool(stack: Stack, webOrigin: string) {
  const userPool = new cognito.UserPool(stack, 'Users', {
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
  return { userPool, client };
}

/** 裏側（Lambda や Render）が Cognito に対してしてよい操作：招待・削除・一時停止と再開・ログインの取り消し */
export const COGNITO_ADMIN_ACTIONS = [
  'cognito-idp:AdminCreateUser',
  'cognito-idp:AdminDeleteUser',
  'cognito-idp:AdminDisableUser',
  'cognito-idp:AdminEnableUser',
  'cognito-idp:AdminUserGlobalSignOut',
];
