/**
 * 公開の後の確かめ（読むだけ。データは作らず、メールも送らない）。
 * 公開のたびに流し、手元のテストでは見つからない本番だけの誤り（CORS の下見、Lambda の中身など）を見つける。
 */
export interface SmokeOutputs {
  SiteUrl: string;
  ApiUrl: string;
  WsUrl: string;
  UserPoolId: string;
  /** 死活確認の URL。無ければ ApiUrl/health（全部 AWS の形）。Render の形では https://〜.onrender.com/health */
  HealthUrl?: string;
}

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
}

export interface HttpResponse {
  status: number;
  /** 名前は小文字 */
  headers: Record<string, string>;
  body: string;
}

/** 通信の部品（テストで差し替える） */
export interface Probe {
  http(req: HttpRequest): Promise<HttpResponse>;
  /** WebSocket の接続を試み、返ってきた HTTP の状態番号（接続できたら 101） */
  wsHandshake(url: string, origin: string): Promise<number>;
}

export interface SmokeResult {
  name: string;
  ok: boolean;
  detail: string;
}

const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];

export async function runSmoke(o: SmokeOutputs, probe: Probe): Promise<SmokeResult[]> {
  const results: SmokeResult[] = [];
  const check = async (name: string, run: () => Promise<string | null>) => {
    try {
      const problem = await run();
      results.push({ name, ok: problem === null, detail: problem ?? 'OK' });
    } catch (error) {
      results.push({ name, ok: false, detail: `通信できない: ${(error as Error).message}` });
    }
  };
  const site = o.SiteUrl.replace(/\/$/, '');
  const api = o.ApiUrl.replace(/\/$/, '');
  let top: HttpResponse | null = null;
  const getTop = async () => (top ??= await probe.http({ method: 'GET', url: `${site}/` }));

  // ---- 画面 ----
  await check('画面: トップが開ける', async () => {
    const res = await getTop();
    return res.status === 200 ? null : `状態 ${res.status}`;
  });
  await check('画面: 設定（config.json）に API と Cognito の場所が入っている', async () => {
    const res = await probe.http({ method: 'GET', url: `${site}/config.json` });
    if (res.status !== 200) return `状態 ${res.status}`;
    const missing = [api, o.WsUrl, o.UserPoolId, '"cognito"'].filter((v) => !res.body.includes(v));
    return missing.length ? `見つからない: ${missing.join(', ')}` : null;
  });
  await check('画面: 中の URL も開ける（index.html が返る）', async () => {
    const res = await probe.http({ method: 'GET', url: `${site}/channels/smoke-check` });
    return res.status === 200 && res.body.includes('<div id="root">') ? null : `状態 ${res.status}`;
  });
  await check('画面: 安全のヘッダーが付いている', async () => {
    const res = await getTop();
    const need = [
      'strict-transport-security',
      'x-frame-options',
      'x-content-type-options',
      'content-security-policy',
      'x-robots-tag',
    ];
    const missing = need.filter((h) => !res.headers[h]);
    return missing.length ? `無い: ${missing.join(', ')}` : null;
  });

  // ---- API ----
  for (const method of METHODS) {
    await check(`API: 画面からの下見（${method}）が通る`, async () => {
      const res = await probe.http({
        method: 'OPTIONS',
        url: `${api}/me`,
        headers: {
          origin: site,
          'access-control-request-method': method,
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      if (res.status < 200 || res.status >= 300) {
        return `状態 ${res.status}（2xx でないとブラウザは本番の通信を送らない）`;
      }
      return res.headers['access-control-allow-origin'] === site
        ? null
        : `access-control-allow-origin が ${res.headers['access-control-allow-origin'] ?? '無い'}`;
    });
  }
  await check('API: よそのサイトからの下見は許さない', async () => {
    const res = await probe.http({
      method: 'OPTIONS',
      url: `${api}/me`,
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
    });
    const allowed = res.headers['access-control-allow-origin'];
    return allowed ? `許している: ${allowed}` : null;
  });
  await check(
    'API: ログインが要る道は、トークンなしで 401（画面が読めるよう CORS つき）',
    async () => {
      const res = await probe.http({ method: 'GET', url: `${api}/me`, headers: { origin: site } });
      if (res.status !== 401) return `状態 ${res.status}`;
      return res.headers['access-control-allow-origin'] === site ? null : 'CORS のヘッダーが無い';
    },
  );
  await check('API: 偽のトークンも 401', async () => {
    const res = await probe.http({
      method: 'GET',
      url: `${api}/channels`,
      headers: { origin: site, authorization: 'Bearer eyJhbGciOiJub25lIn0.e30.' },
    });
    return res.status === 401 ? null : `状態 ${res.status}`;
  });
  await check('API: /health でサーバー（Lambda・Render）まで届く', async () => {
    const res = await probe.http({ method: 'GET', url: o.HealthUrl ?? `${api}/health` });
    if (res.status !== 200) return `状態 ${res.status}`;
    return res.body.includes('"ok":true') ? null : `中身が違う: ${res.body.slice(0, 80)}`;
  });

  // ---- WebSocket ----
  await check('WebSocket: チケットなしの接続は 403 で断る', async () => {
    const status = await probe.wsHandshake(o.WsUrl, site);
    return status === 403 ? null : `状態 ${status}`;
  });
  await check('WebSocket: よそのサイトからの接続は 403 で断る', async () => {
    const status = await probe.wsHandshake(
      `${o.WsUrl}?ticket=AAAAAAAAAAAAAAAAAAAAAAAA`,
      'https://evil.example',
    );
    return status === 403 ? null : `状態 ${status}`;
  });

  return results;
}
