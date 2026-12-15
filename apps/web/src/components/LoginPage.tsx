import { loginIdSchema } from '@chat/shared';
import { useState, type FormEvent } from 'react';
import { AuthError, MIN_PASSWORD_LENGTH, type AuthClient } from '../auth/types.ts';
import { PrivacyPolicyLink } from './PrivacyPolicy.tsx';

interface Props {
  auth: AuthClient;
  onSignedIn: () => void;
  /** ログイン画面に戻された理由 */
  notice?: string;
}

export function LoginPage({ auth, onSignedIn, notice }: Props) {
  const [step, setStep] = useState<'login' | 'setup'>('login');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [loginId, setLoginId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(e instanceof AuthError ? e.message : 'ログインできませんでした');
    } finally {
      setBusy(false);
    }
  }

  function submitLogin(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const result = await auth.signIn(name, password);
      if (result.kind === 'new_password_required') {
        setStep('setup');
        setPassword('');
      } else {
        onSignedIn();
      }
    });
  }

  function submitSetup(e: FormEvent) {
    e.preventDefault();
    const id = loginIdSchema.safeParse(loginId);
    if (!id.success) {
      setError(id.error.issues[0]?.message ?? 'ユーザーID の形が正しくありません');
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`);
      return;
    }
    if (newPassword !== confirm) {
      setError('確認用のパスワードが一致しません');
      return;
    }
    void run(async () => {
      await auth.completeNewPassword(newPassword, id.data);
      onSignedIn();
    });
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <h1>社内チャット</h1>
        {notice && step === 'login' && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {step === 'login' ? (
          <form onSubmit={submitLogin}>
            <p className="login-lead">
              ユーザーID
              とパスワードでログインします。はじめての方は、招待メールに書かれた招待コードと仮パスワードを入れてください。
            </p>
            <label>
              ユーザーID（はじめての方は招待コード）
              <input
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              パスワード
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" type="submit" disabled={busy}>
              {busy ? 'ログイン中…' : 'ログイン'}
            </button>
          </form>
        ) : (
          <form onSubmit={submitSetup}>
            <p className="login-lead">
              はじめてのログインです。次からログインに使うユーザーID
              とパスワードを決めてください。ユーザーID はあとから変えられません。
            </p>
            <label>
              ユーザーID
              <input
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={32}
                aria-describedby="login-id-rule"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
              />
            </label>
            <p id="login-id-rule" className="field-hint">
              英小文字で始め、英小文字・数字・「.」「_」「-」で 3〜32 文字（例：tanaka.taro）
            </p>
            <label>
              新しいパスワード
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </label>
            <label>
              新しいパスワード（確認）
              <input
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            <p className="field-hint">パスワードは {MIN_PASSWORD_LENGTH} 文字以上</p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" type="submit" disabled={busy}>
              {busy ? '設定中…' : 'ユーザーID とパスワードを決めて始める'}
            </button>
          </form>
        )}
        <div className="login-note">
          この社内チャットは、招待された社員だけが使えます。
          <br />
          <PrivacyPolicyLink />
        </div>
      </div>
    </main>
  );
}
