import type { RealtimeEvent } from '@chat/shared';

export type ConnectionState = 'connecting' | 'open' | 'closed';

interface Options {
  url: string;
  /** 接続に使う使い捨てのチケットを API から受け取る */
  getTicket: () => Promise<string | null>;
  onEvent: (event: RealtimeEvent) => void;
  onState: (state: ConnectionState) => void;
  /** 切れた後につながり直したとき。見逃した出来事を取り戻すため、一覧を読み直す */
  onReconnect: () => void;
}

/** API Gateway の WebSocket は無通信 10 分で切れるので、それより短い間隔で ping を送る */
const PING_INTERVAL_MS = 4 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 30_000;

/** つながりが切れても、待ち時間を伸ばしながら自動でつなぎ直す */
export function connectRealtime(options: Options): () => void {
  let socket: WebSocket | null = null;
  let stopped = false;
  let attempts = 0;
  let everOpened = false;
  let pingTimer: number | undefined;
  let retryTimer: number | undefined;

  async function open() {
    if (stopped) return;
    options.onState('connecting');
    const ticket = await options.getTicket().catch(() => null);
    if (stopped) return;
    if (!ticket) {
      // チケットを受け取れなければ、少し待ってやり直す
      options.onState('closed');
      retryTimer = window.setTimeout(open, Math.min(1000 * 2 ** attempts++, MAX_RETRY_DELAY_MS));
      return;
    }
    const url = new URL(options.url, location.href);
    url.searchParams.set('ticket', ticket);
    socket = new WebSocket(url);

    socket.onopen = () => {
      if (everOpened) options.onReconnect();
      everOpened = true;
      attempts = 0;
      options.onState('open');
      pingTimer = window.setInterval(() => socket?.send('ping'), PING_INTERVAL_MS);
    };
    socket.onmessage = (e) => {
      if (e.data === 'pong' || typeof e.data !== 'string') return;
      try {
        options.onEvent(JSON.parse(e.data) as RealtimeEvent);
      } catch {
        // 形式の違うデータは無視する
      }
    };
    socket.onclose = () => {
      window.clearInterval(pingTimer);
      socket = null;
      if (stopped) return;
      options.onState('closed');
      const delay = Math.min(1000 * 2 ** attempts, MAX_RETRY_DELAY_MS);
      attempts += 1;
      retryTimer = window.setTimeout(open, delay);
    };
  }

  // 画面に戻ってきたときに切れていれば、すぐつなぎ直す
  const onVisible = () => {
    if (document.visibilityState === 'visible' && !socket && !stopped) {
      window.clearTimeout(retryTimer);
      attempts = 0;
      void open();
    }
  };
  document.addEventListener('visibilitychange', onVisible);
  void open();

  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisible);
    window.clearTimeout(retryTimer);
    window.clearInterval(pingTimer);
    socket?.close();
  };
}
