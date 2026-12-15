import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryTicketStore, TICKET_TTL_MS } from './memory-tickets.ts';

describe('MemoryTicketStore', () => {
  afterEach(() => vi.useRealTimers());

  it('チケットは一度だけ使える', async () => {
    const store = new MemoryTicketStore();
    const ticket = await store.issue('u1');
    expect(await store.consume(ticket)).toBe('u1');
    expect(await store.consume(ticket)).toBeNull();
  });

  it('期限が過ぎたチケットは使えない', async () => {
    vi.useFakeTimers();
    const store = new MemoryTicketStore();
    const ticket = await store.issue('u1');
    vi.advanceTimersByTime(TICKET_TTL_MS + 1);
    expect(await store.consume(ticket)).toBeNull();
  });
});
