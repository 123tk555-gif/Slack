import type { RealtimeEvent } from '@chat/shared';
import type { WebSocket } from 'ws';
import type { Notifier } from '../ports.ts';

/** ローカル用。利用者 ID ごとに、開いている WebSocket へ送る */
export class LocalNotifier implements Notifier {
  private sockets = new Map<string, Set<WebSocket>>();

  add(userId: string, socket: WebSocket) {
    const set = this.sockets.get(userId) ?? new Set();
    set.add(socket);
    this.sockets.set(userId, set);
  }

  remove(userId: string, socket: WebSocket) {
    this.sockets.get(userId)?.delete(socket);
  }

  /** アカウントの停止・削除で、その利用者の接続をすべて切る */
  async disconnect(userId: string) {
    for (const socket of this.sockets.get(userId) ?? []) socket.close(4001, 'signed out');
    this.sockets.delete(userId);
  }

  async notify(userIds: string[], event: RealtimeEvent) {
    const payload = JSON.stringify(event);
    for (const userId of new Set(userIds)) {
      for (const socket of this.sockets.get(userId) ?? []) {
        if (socket.readyState === socket.OPEN) socket.send(payload);
      }
    }
  }
}
