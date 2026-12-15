import { LIMITS, type AuditEntry, type Role, type User } from '@chat/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useChat } from '../ChatContext.tsx';
import { formatDateTime } from '../time.ts';

type Tab = 'users' | 'audit';

const TABS: ReadonlyArray<readonly [Tab, string]> = [
  ['users', '利用者'],
  ['audit', '操作の記録'],
];

/** 管理者の画面：社員の招待・一時停止・削除と、操作の記録。メッセージの中身は扱わない */
export function AdminView() {
  const [tab, setTab] = useState<Tab>('users');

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
      <div className="tabs" role="tablist" aria-label="管理の項目">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`panel-${key}`}
            className={`tab ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="list-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'users' ? <UsersPanel /> : <AuditPanel />}
      </div>
    </section>
  );
}

type UserAction = 'suspend' | 'reactivate' | 'delete';

function UsersPanel() {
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

  async function act(user: User, kind: UserAction) {
    const who = `${user.displayName}さん（${user.loginId ?? user.email}）`;
    const question: Record<UserAction, string> = {
      suspend: `${who}を一時停止しますか？\nすぐにログアウトされ、再開するまでログインできなくなります。投稿と参加中のチャンネルは残ります。`,
      reactivate: `${who}の停止を解除しますか？\nまたログインできるようになります。`,
      delete: `${who}のアカウントを削除しますか？\nこの人はログインできなくなり、すべてのチャンネルから外れます。元に戻せません。`,
    };
    const done: Record<UserAction, string> = {
      suspend: `${user.displayName}さんを一時停止しました。`,
      reactivate: `${user.displayName}さんの停止を解除しました。`,
      delete: `${user.displayName}さんのアカウントを削除しました。`,
    };
    if (!window.confirm(question[kind])) return;
    try {
      if (kind === 'suspend') await api.suspendUser(user.id);
      else if (kind === 'reactivate') await api.reactivateUser(user.id);
      else await api.deleteUser(user.id);
      setNotice(done[kind]);
      load();
      void refreshUsers();
    } catch (err) {
      showError(err);
    }
  }

  return (
    <>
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
              <th scope="col">状態</th>
              <th scope="col">招待日時</th>
              <th scope="col">
                <span className="visually-hidden">操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className={user.suspended ? 'suspended' : undefined}>
                <td>{user.displayName}</td>
                <td>{user.loginId ?? <span className="muted">未設定（初回ログイン前）</span>}</td>
                <td>{user.email}</td>
                <td>{user.role === 'admin' ? '管理者' : '一般'}</td>
                <td>
                  {user.suspended ? <strong className="status-stopped">停止中</strong> : '利用中'}
                </td>
                <td>{formatDateTime(user.createdAt)}</td>
                <td>
                  {user.id !== state.me.id && (
                    <div className="row-actions">
                      {user.suspended ? (
                        <button type="button" onClick={() => void act(user, 'reactivate')}>
                          再開
                        </button>
                      ) : (
                        <button type="button" onClick={() => void act(user, 'suspend')}>
                          停止
                        </button>
                      )}
                      <button
                        type="button"
                        className="danger"
                        onClick={() => void act(user, 'delete')}
                      >
                        削除
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function channelLabel(entry: AuditEntry): string {
  return entry.channelName ? `#${entry.channelName}` : '非公開チャンネル';
}

/** 記録を文章にする。メッセージの本文は記録していないので出ない */
function describe(entry: AuditEntry): string {
  const target = `${entry.targetUserName ?? '（不明）'}さん`;
  switch (entry.action) {
    case 'user.invited':
      return `${target}を招待`;
    case 'user.deleted':
      return `${target}のアカウントを削除`;
    case 'user.suspended':
      return `${target}を一時停止`;
    case 'user.reactivated':
      return `${target}の停止を解除`;
    case 'channel.created':
      return `${channelLabel(entry)}を作成`;
    case 'channel.joined':
      return `${channelLabel(entry)}に参加`;
    case 'channel.left':
      return `${channelLabel(entry)}から退出`;
    case 'channel.member_added':
      return `${target}を${channelLabel(entry)}に追加`;
    case 'channel.member_removed':
      return `${target}を${channelLabel(entry)}から外す`;
    case 'message.deleted':
      return `${channelLabel(entry)}で自分のメッセージを削除`;
  }
}

function AuditPanel() {
  const { api, showError } = useChat();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (before?: string) => {
      setLoading(true);
      try {
        const page = await api.audit(before);
        setEntries((current) => (before && current ? [...current, ...page.entries] : page.entries));
        setCursor(page.nextCursor);
      } catch (e) {
        showError(e);
      } finally {
        setLoading(false);
      }
    },
    [api, showError],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <p className="muted small">
        「誰が・いつ・何をしたか」だけを記録しています。メッセージの本文や、非公開チャンネルの名前は記録しません。記録は
        1 年たつと自動で消えます。
      </p>
      {entries === null ? (
        <p className="muted">読み込み中…</p>
      ) : entries.length === 0 ? (
        <p className="muted">まだ記録はありません。</p>
      ) : (
        <table className="user-table audit-table">
          <thead>
            <tr>
              <th scope="col">日時</th>
              <th scope="col">操作した人</th>
              <th scope="col">内容</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td>
                  <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>
                </td>
                <td>{entry.actorName}</td>
                <td>{describe(entry)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && (
        <div className="load-older">
          <button type="button" disabled={loading} onClick={() => void load(cursor)}>
            {loading ? '読み込み中…' : 'さらに前の記録を読む'}
          </button>
        </div>
      )}
    </>
  );
}
