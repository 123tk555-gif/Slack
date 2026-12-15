import type { User } from '@chat/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createApi } from './api.ts';
import { LocalAuthClient } from './auth/local.ts';
import type { AuthClient } from './auth/types.ts';
import { ChatProvider } from './ChatContext.tsx';
import { ChatLayout } from './components/ChatLayout.tsx';
import { LoginPage } from './components/LoginPage.tsx';
import { loadConfig, websocketUrl, type AppConfig } from './config.ts';

async function createAuth(config: AppConfig): Promise<AuthClient> {
  if (config.authMode === 'local') return new LocalAuthClient();
  // Cognito の部品は本番でだけ読み込む
  const { CognitoAuthClient } = await import('./auth/cognito.ts');
  return new CognitoAuthClient(config);
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  /** notice：ログイン画面に出す理由（停止された、ログインが切れた など） */
  | { kind: 'signed_out'; notice?: string }
  | { kind: 'signed_in'; me: User };

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [auth, setAuth] = useState<AuthClient | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  const signOut = useCallback(() => {
    void auth?.signOut();
    setPhase({ kind: 'signed_out' });
  }, [auth]);

  const api = useMemo(
    () =>
      auth && config
        ? createApi(
            auth,
            (notice) => {
              // 残っているログインを消してから、理由を添えてログイン画面に戻す
              void auth.signOut();
              setPhase({ kind: 'signed_out', notice });
            },
            config.apiUrl ?? '/api',
          )
        : null,
    [auth, config],
  );

  const enter = useCallback(async () => {
    if (!api) return;
    try {
      setPhase({ kind: 'signed_in', me: await api.me() });
    } catch {
      setPhase({ kind: 'signed_out' });
    }
  }, [api]);

  useEffect(() => {
    loadConfig()
      .then(async (c) => {
        setConfig(c);
        setAuth(await createAuth(c));
      })
      .catch((e: Error) => setPhase({ kind: 'failed', message: e.message }));
  }, []);

  useEffect(() => {
    if (!auth || !api) return;
    void auth.restore().then((ok) => (ok ? enter() : setPhase({ kind: 'signed_out' })));
  }, [auth, api, enter]);

  if (phase.kind === 'failed') {
    return (
      <main className="center-page">
        <p role="alert">{phase.message}</p>
      </main>
    );
  }
  if (phase.kind === 'loading' || !auth || !api || !config) {
    return (
      <main className="center-page" aria-busy="true">
        <p>読み込み中…</p>
      </main>
    );
  }
  if (phase.kind === 'signed_out') {
    return <LoginPage auth={auth} onSignedIn={enter} notice={phase.notice} />;
  }

  return (
    <ChatProvider
      key={phase.me.id}
      me={phase.me}
      api={api}
      wsUrl={websocketUrl(config)}
      onSignOut={signOut}
    >
      <ChatLayout />
    </ChatProvider>
  );
}
