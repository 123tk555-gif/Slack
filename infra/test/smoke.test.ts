import { describe, expect, it } from 'vitest';
import { runSmoke, type HttpRequest, type HttpResponse, type Probe } from '../lib/smoke.ts';

const outputs = {
  SiteUrl: 'https://site.example',
  ApiUrl: 'https://api.example',
  WsUrl: 'wss://ws.example/prod',
  UserPoolId: 'ap-northeast-1_abc',
};

const securityHeaders = {
  'strict-transport-security': 'max-age=1',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'",
  'x-robots-tag': 'noindex',
};

/** 正しく公開できているときの答え */
function healthy(req: HttpRequest): HttpResponse {
  const cors: Record<string, string> =
    req.headers?.origin === outputs.SiteUrl
      ? { 'access-control-allow-origin': outputs.SiteUrl }
      : {};
  if (req.url === 'https://site.example/config.json') {
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        authMode: 'cognito',
        apiUrl: outputs.ApiUrl,
        wsUrl: outputs.WsUrl,
        userPoolId: outputs.UserPoolId,
      }),
    };
  }
  if (req.url.startsWith(outputs.SiteUrl)) {
    return { status: 200, headers: securityHeaders, body: '<div id="root"></div>' };
  }
  if (req.method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
  if (req.url.endsWith('/health')) return { status: 200, headers: {}, body: '{"ok":true}' };
  return { status: 401, headers: cors, body: '{"message":"Unauthorized"}' };
}

const probeOf = (http: (req: HttpRequest) => HttpResponse, ws = 403): Probe => ({
  http: async (req) => http(req),
  wsHandshake: async () => ws,
});

describe('runSmoke', () => {
  it('正しく公開できていれば、すべて合格', async () => {
    const results = await runSmoke(outputs, probeOf(healthy));
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBe(14);
  });

  it('下見が 401（ANY ルートの誤り）なら不合格', async () => {
    const results = await runSmoke(
      outputs,
      probeOf((req) =>
        req.method === 'OPTIONS' ? { status: 401, headers: {}, body: '' } : healthy(req),
      ),
    );
    expect(results.filter((r) => !r.ok).map((r) => r.name)).toContain(
      'API: 画面からの下見（GET）が通る',
    );
  });

  it('WebSocket がチケットなしでつながってしまうなら不合格', async () => {
    const results = await runSmoke(outputs, probeOf(healthy, 101));
    expect(results.filter((r) => !r.ok)).toHaveLength(2);
  });

  it('CSP が無ければ不合格', async () => {
    const results = await runSmoke(
      outputs,
      probeOf((req) => {
        const res = healthy(req);
        if (!req.url.startsWith(outputs.SiteUrl)) return res;
        const { 'content-security-policy': _csp, ...rest } = securityHeaders;
        return { ...res, headers: rest };
      }),
    );
    expect(results.find((r) => r.name === '画面: 安全のヘッダーが付いている')?.detail).toBe(
      '無い: content-security-policy',
    );
  });
});

describe('runSmoke（裏側を Render にした形）', () => {
  const render = {
    ...outputs,
    ApiUrl: 'https://chat.onrender.com/api',
    WsUrl: 'wss://chat.onrender.com/ws',
    HealthUrl: 'https://chat.onrender.com/health',
  };
  /** Render のサーバーは /health をパスの先頭で答え、/api/health は無い */
  const renderHealthy = (req: HttpRequest): HttpResponse => {
    if (req.url === 'https://chat.onrender.com/health') {
      return { status: 200, headers: {}, body: '{"ok":true}' };
    }
    if (req.url === 'https://chat.onrender.com/api/health') {
      return { status: 401, headers: {}, body: '' };
    }
    if (req.url === 'https://site.example/config.json') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ authMode: 'cognito', ...render, userPoolId: render.UserPoolId }),
      };
    }
    return healthy(req);
  };

  it('死活確認は HealthUrl を見て、すべて合格', async () => {
    const results = await runSmoke(render, probeOf(renderHealthy));
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it('HealthUrl が無いと、API の下の /health を見てしまい不合格になる', async () => {
    const { HealthUrl: _unused, ...withoutHealth } = render;
    const results = await runSmoke(withoutHealth, probeOf(renderHealthy));
    expect(results.filter((r) => !r.ok).map((r) => r.name)).toEqual([
      'API: /health でサーバー（Lambda・Render）まで届く',
    ]);
  });
});
