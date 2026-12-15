import type { APIGatewayProxyResultV2, APIGatewayProxyWebsocketEventV2 } from 'aws-lambda';
import { createAwsContext } from './context.ts';

const { repo, connections } = createAwsContext();

type WsEvent = APIGatewayProxyWebsocketEventV2 & {
  queryStringParameters?: Record<string, string | undefined>;
  headers?: Record<string, string | undefined>;
};

/**
 * WebSocket の入口。接続のときに使い捨てのチケットを確かめ、利用者と接続を結びつける。
 * 受け取るのは接続を保つための ping だけ（投稿は HTTP API で受け付ける）
 */
export async function handler(event: WsEvent): Promise<APIGatewayProxyResultV2> {
  const { routeKey, connectionId } = event.requestContext;

  if (routeKey === '$connect') {
    // 自分たちの画面以外のページからの接続は断る
    const origin = event.headers?.origin ?? event.headers?.Origin;
    if (process.env.WEB_ORIGIN && origin !== process.env.WEB_ORIGIN) return { statusCode: 403 };

    const userId = await connections.consume(event.queryStringParameters?.ticket ?? '');
    const user = userId ? await repo.getUser(userId) : null;
    if (!user || user.suspended) return { statusCode: 403 };
    await connections.addConnection(connectionId, user.id);
    return { statusCode: 200 };
  }

  if (routeKey === '$disconnect') {
    await connections.removeConnection(connectionId);
  }
  return { statusCode: 200 };
}
