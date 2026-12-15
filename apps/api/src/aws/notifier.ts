import {
  ApiGatewayManagementApiClient,
  DeleteConnectionCommand,
  GoneException,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import type { RealtimeEvent } from '@chat/shared';
import type { Notifier } from '../ports.ts';
import type { ConnectionStore } from './connections.ts';

/** 利用者の WebSocket の接続を探して送る。切れていた接続は片付ける */
export class ApiGatewayNotifier implements Notifier {
  private readonly client: ApiGatewayManagementApiClient;

  constructor(
    endpoint: string,
    private readonly connections: ConnectionStore,
  ) {
    this.client = new ApiGatewayManagementApiClient({ endpoint });
  }

  async disconnect(userId: string) {
    const ids = await this.connections.listConnectionIds(userId);
    await Promise.all(
      ids.map(async (ConnectionId) => {
        try {
          await this.client.send(new DeleteConnectionCommand({ ConnectionId }));
        } catch (error) {
          if (!(error instanceof GoneException)) throw error;
        }
        await this.connections.removeUserConnection(userId, ConnectionId);
      }),
    );
  }

  async notify(userIds: string[], event: RealtimeEvent) {
    const data = new TextEncoder().encode(JSON.stringify(event));
    await Promise.all(
      [...new Set(userIds)].map(async (userId) => {
        const ids = await this.connections.listConnectionIds(userId);
        await Promise.all(
          ids.map(async (ConnectionId) => {
            try {
              await this.client.send(new PostToConnectionCommand({ ConnectionId, Data: data }));
            } catch (error) {
              if (error instanceof GoneException) {
                await this.connections.removeUserConnection(userId, ConnectionId);
              } else {
                // 1 つの接続に送れなくても、ほかの人への配信と投稿そのものは止めない
                console.error(
                  JSON.stringify({
                    event: 'post_to_connection_failed',
                    name: (error as Error).name,
                  }),
                );
              }
            }
          }),
        );
      }),
    );
  }
}
