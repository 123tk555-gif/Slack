import { LIMITS, type Role, type User } from '@chat/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useChat } from '../ChatContext.tsx';
import { formatDateTime } from '../time.ts';

/** 管理者の画面：社員の招待とアカウントの削除。メッセージの中身は扱わない */
export function AdminView() {
  const { state, api, showError, refreshUsers } = useChat();
  const [users, setUsers] = useState<User[] | null>(null);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api.adminUsers().then(setUsers).catch(showError);
  }, [api, showError]);

  useEffect(load, [load]);

  async function invite(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const { user, temporaryPassword } = await api.inviteUser({ email, displayName, role });
      setNotice(
        temporaryPassword
          ? `${user.displayName}さんを招待しました。招待コード：${user.inviteCode} 仮パスワード：${temporaryPassword}（ローカル開発用の表示です。本番ではメールで届きます）`
          : `${user.displayName}さんを招待しました。招待コードと仮パスワードがメールで届きます。初回ログインで、本人がユーザーID を決めます。`,
      );
      setEmail('');
      setDisplayName('');
      setRole('member');
      load();
      void refreshUsers();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  async function removeUser(user: User) {
    if (
      !window.confirm(
        `${user.displayName}さん（${user.loginId ?? user.email}）のアカウントを削除しますか？\nこの人はログインできなくなります。`,
      )
    ) {
      return;
    }
    try {
      await api.deleteUser(user.id);
      setNotice(`${user.displayName}さんのアカウントを削除しました。`);
      load();
      void refreshUsers();
    } catch (err) {
      showError(err);
    }
  }

  return (
    <section className="list-view" aria-labelledby="admin-title">
      <header className="pane-header">
        <div>
          <h2 id="admin-title">利用者の管理</h2>
          <p className="muted small">
            社内専用のため、ここで招待した人だけが使えます。社外の人は招待しないでください。
          </p>
        </div>
      </header>
      <div className="list-body">
        <form className="form invite-form" onSubmit={invite}>
          <h3>社員を招待する</h3>
          <label>
            メールアドレス（招待メールの送り先）
            <input
              type="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            表示名
            <input
              required
              maxLength={LIMITS.displayName}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </label>
          <label>
            権限
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="member">一般</option>
              <option value="admin">管理者</option>
            </select>
          </label>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={busy}>
              招待する
            </button>
          </div>
        </form>
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}

        <h3>利用者一覧</h3>
        {users === null ? (
          <p className="muted">読み込み中…</p>
        ) : (
          <table className="user-table">
            <thead>
              <tr>
                <th scope="col">表示名</th>
                <th scope="col">ユーザーID</th>
                <th scope="col">メールアドレス</th>
                <th scope="col">権限</th>
                <th scope="col">招待日時</th>
                <th scope="col">
                  <span className="visually-hidden">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>{user.displayName}</td>
                  <td>{user.loginId ?? <span className="muted">未設定（初回ログイン前）</span>}</td>
                  <td>{user.email}</td>
                  <td>{user.role === 'admin' ? '管理者' : '一般'}</td>
                  <td>{formatDateTime(user.createdAt)}</td>
                  <td>
                    {user.id !== state.me.id && (
                      <button
                        type="button"
                        className="danger"
                        onClick={() => void removeUser(user)}
                      >
                        削除
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
