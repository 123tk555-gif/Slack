import { useState, type FormEvent } from 'react';
import { useChat } from '../ChatContext.tsx';
import { BrowseChannelsDialog } from './BrowseChannelsDialog.tsx';
import { CreateChannelDialog } from './CreateChannelDialog.tsx';
import { PrivacyPolicyLink } from './PrivacyPolicy.tsx';

export function Sidebar() {
  const { state, setView, signOut } = useChat();
  const { me, channels, view } = state;
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<'create' | 'browse' | null>(null);

  const joined = channels.filter((c) => c.isMember);
  const mentionCount = joined.filter((c) => c.hasUnreadMention).length;

  function submitSearch(e: FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q) setView({ kind: 'search', query: q });
  }

  return (
    <nav id="sidebar" className="sidebar" aria-label="チャンネルとメニュー">
      <header className="sidebar-header">
        <h1>社内チャット</h1>
        <div className="me-row">
          <span className="me-name">{me.displayName}</span>
          <button type="button" className="link-button on-dark" onClick={signOut}>
            ログアウト
          </button>
        </div>
      </header>

      <form className="search-form" role="search" onSubmit={submitSearch}>
        <label className="visually-hidden" htmlFor="search">
          メッセージを検索
        </label>
        <input
          id="search"
          type="search"
          placeholder="メッセージを検索"
          value={query}
          maxLength={100}
          onChange={(e) => setQuery(e.target.value)}
        />
      </form>

      <ul className="nav-list">
        <li>
          <button
            type="button"
            className={`nav-item ${view?.kind === 'mentions' ? 'active' : ''}`}
            aria-current={view?.kind === 'mentions' ? 'page' : undefined}
            onClick={() => setView({ kind: 'mentions' })}
          >
            <span aria-hidden="true">@</span> メンション
            {mentionCount > 0 && (
              <span
                className="badge"
                aria-label={`未読のメンションがあるチャンネル ${mentionCount} 件`}
              >
                {mentionCount}
              </span>
            )}
          </button>
        </li>
        {me.role === 'admin' && (
          <li>
            <button
              type="button"
              className={`nav-item ${view?.kind === 'admin' ? 'active' : ''}`}
              aria-current={view?.kind === 'admin' ? 'page' : undefined}
              onClick={() => setView({ kind: 'admin' })}
            >
              <span aria-hidden="true">⚙</span> 利用者の管理
            </button>
          </li>
        )}
      </ul>

      <h2 className="section-title">チャンネル</h2>
      <ul className="nav-list">
        {joined.map((channel) => {
          const active = view?.kind === 'channel' && view.channelId === channel.id;
          const unread = channel.unreadCount > 0;
          return (
            <li key={channel.id}>
              <button
                type="button"
                className={`nav-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => setView({ kind: 'channel', channelId: channel.id })}
              >
                <span className="channel-icon" aria-hidden="true">
                  {channel.visibility === 'private' ? '🔒' : '#'}
                </span>
                <span className="channel-name">{channel.name}</span>
                {channel.visibility === 'private' && (
                  <span className="visually-hidden">（非公開）</span>
                )}
                {unread && (
                  <span
                    className={`badge ${channel.hasUnreadMention ? 'mention' : ''}`}
                    aria-label={`未読 ${channel.unreadCount} 件${channel.hasUnreadMention ? '、メンションあり' : ''}`}
                  >
                    {channel.hasUnreadMention ? '@' : ''}
                    {channel.unreadCount >= 99 ? '99+' : channel.unreadCount}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="sidebar-actions">
        <button type="button" className="link-button on-dark" onClick={() => setDialog('create')}>
          ＋ チャンネルを作る
        </button>
        <button type="button" className="link-button on-dark" onClick={() => setDialog('browse')}>
          チャンネルを探す
        </button>
      </div>

      <footer className="sidebar-footer">
        <PrivacyPolicyLink />
      </footer>

      {dialog === 'create' && <CreateChannelDialog onClose={() => setDialog(null)} />}
      {dialog === 'browse' && <BrowseChannelsDialog onClose={() => setDialog(null)} />}
    </nav>
  );
}
