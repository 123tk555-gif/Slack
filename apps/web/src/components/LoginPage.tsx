import { useState, type FormEvent } from 'react';
import { AuthError, MIN_PASSWORD_LENGTH, type AuthClient } from '../auth/types.ts';
import { PrivacyPolicyLink } from './PrivacyPolicy.tsx';

interface Props {
  auth: AuthClient;
  onSignedIn: () => void;
}

export function LoginPage({ auth, onSignedIn }: Props) {
  const [step, setStep] = useState<'login' | 'new_password'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
      const result = await auth.signIn(email, password);
      if (result.kind === 'new_password_required') {
        setStep('new_password');
        setPassword('');
      } else {
        onSignedIn();
      }
    });
  }

  function submitNewPassword(e: FormEvent) {
    e.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`);
      return;
    }
    if (newPassword !== confirm) {
      setError('確認用のパスワードが一致しません');
      return;
    }
    void run(async () => {
      await auth.completeNewPassword(newPassword);
      onSignedIn();
    });
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <h1>社内チャット</h1>
        {step === 'login' ? (
          <form onSubmit={submitLogin}>
            <p className="login-lead">管理者から届いた招待のメールアドレスでログインします。</p>
            <label>
              メールアドレス
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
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
          <form onSubmit={submitNewPassword}>
            <p className="login-lead">
              はじめてのログインです。これから使うパスワードを決めてください（
              {MIN_PASSWORD_LENGTH} 文字以上）。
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
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" type="submit" disabled={busy}>
              {busy ? '設定中…' : 'パスワードを決めて始める'}
            </button>
          </form>
        )}
        <p className="login-note">
          この社内チャットは、招待された社員だけが使えます。
          <br />
          <PrivacyPolicyLink />
        </p>
      </div>
    </main>
  );
}
