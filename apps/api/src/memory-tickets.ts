import { randomBytes } from 'node:crypto';
import type { TicketStore } from './ports.ts';

export const TICKET_TTL_MS = 60_000;

/** ローカル開発とテスト用のチケット置き場 */
export class MemoryTicketStore implements TicketStore {
  private tickets = new Map<string, { userId: string; expiresAt: number }>();

  async issue(userId: string) {
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, { userId, expiresAt: Date.now() + TICKET_TTL_MS });
    return ticket;
  }

  async consume(ticket: string) {
    const entry = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return entry && entry.expiresAt > Date.now() ? entry.userId : null;
  }
}
