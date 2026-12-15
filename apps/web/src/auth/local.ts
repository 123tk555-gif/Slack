import { AuthError, type AuthClient, type SignInResult } from './types.ts';

const STORAGE_KEY = 'chat.localToken';

async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = res.status === 204 ? {} : await res.json();
  if (!res.ok) throw new AuthError(data?.error?.message ?? 'ログインできませんでした');
  return data as { token?: string; challenge?: string; session?: string };
}

/** ローカル開発用サーバーのログイン。トークンはタブを閉じると消える場所に置く */
export class LocalAuthClient implements AuthClient {
  private session: string | null = null;

  async restore() {
    return sessionStorage.getItem(STORAGE_KEY) !== null;
  }

  async signIn(name: string, password: string): Promise<SignInResult> {
    const data = await post('login', { loginId: name, password });
    if (data.challenge === 'NEW_PASSWORD_REQUIRED' && data.session) {
      this.session = data.session;
      return { kind: 'new_password_required' };
    }
    sessionStorage.setItem(STORAGE_KEY, data.token ?? '');
    return { kind: 'signed_in' };
  }

  async completeNewPassword(newPassword: string, loginId: string) {
    if (!this.session) throw new AuthError('もう一度ログインしてください');
    const data = await post('new-password', { session: this.session, newPassword, loginId });
    this.session = null;
    sessionStorage.setItem(STORAGE_KEY, data.token ?? '');
  }

  async signOut() {
    const token = sessionStorage.getItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
    if (token) await post('logout', {}, token).catch(() => undefined);
  }

  async getToken() {
    return sessionStorage.getItem(STORAGE_KEY) || null;
  }
}
