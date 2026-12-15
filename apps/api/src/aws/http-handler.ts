import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import { handleApiRequest } from '../router.ts';
import { createAwsContext, jsonLogger } from './context.ts';

const MAX_BODY_BYTES = 64 * 1024;
const { repo, service } = createAwsContext();

const json = (statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: body === null ? '' : JSON.stringify(body),
});

/** HTTP API の入口。ログインの確認（JWT）は API Gateway が済ませている */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): Promise<APIGatewayProxyStructuredResultV2> {
  const raw = event.body
    ? event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body
    : null;
  if (raw && Buffer.byteLength(raw) > MAX_BODY_BYTES) {
    return json(413, { error: { code: 'too_large', message: '送信内容が大きすぎます' } });
  }

  // Cognito の利用者 ID（sub）で、招待済みの利用者かを確かめる。削除された人は null になる
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const user = typeof claims.sub === 'string' ? await repo.getUser(claims.sub) : null;
  // 本人が初回ログインで決めたユーザーID（Cognito の preferred_username）を、こちらの記録にも写す
  const loginId =
    typeof claims.preferred_username === 'string' ? claims.preferred_username : undefined;
  const actor = user ? await service.syncLoginId(user, loginId) : null;

  const res = await handleApiRequest(
    service,
    {
      method: event.requestContext.http.method,
      path: event.rawPath,
      query: event.queryStringParameters ?? {},
      rawBody: raw,
      actor,
    },
    jsonLogger,
  );
  return json(res.status, res.body);
}
