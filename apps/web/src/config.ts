/** 起動時に /config.json から読む設定。公開先ごとの値は、公開の作業で書き出す */
export type AppConfig =
  | { authMode: 'local'; apiUrl?: string; wsUrl?: string }
  | {
      authMode: 'cognito';
      apiUrl: string;
      region: string;
      userPoolId: string;
      userPoolClientId: string;
      wsUrl: string;
    };

export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch('/config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('設定を読み込めませんでした');
  return (await res.json()) as AppConfig;
}

export function websocketUrl(config: AppConfig): string {
  if (config.wsUrl) return config.wsUrl;
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/ws`;
}
