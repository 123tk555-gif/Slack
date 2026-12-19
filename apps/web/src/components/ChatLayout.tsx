import { useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import type { View } from '../store.ts';
import { AdminView } from './AdminView.tsx';
import { ChannelView } from './ChannelView.tsx';
import { MentionsView } from './MentionsView.tsx';
import { SearchView } from './SearchView.tsx';
import { Sidebar } from './Sidebar.tsx';
import { ThreadPanel } from './ThreadPanel.tsx';

export function ChatLayout() {
  const { state, error, clearError } = useChat();
  const { view, thread, connection } = state;

  // スマートフォンの幅では、サイドバーを「メニュー」から開く。
  // 開いたときの画面を覚えておき、別の画面に移ったら自動で閉じる
  const [menuOpenedAt, setMenuOpenedAt] = useState<View | null | undefined>(undefined);
  const menuOpen = menuOpenedAt !== undefined && menuOpenedAt === view;
  const closeMenu = () => setMenuOpenedAt(undefined);

  return (
    <div
      className={`layout ${thread ? 'with-thread' : ''} ${menuOpen ? 'menu-open' : ''}`}
      onKeyDown={(e) => {
        if (menuOpen && e.key === 'Escape') closeMenu();
      }}
    >
      <Sidebar />
      {menuOpen && <div className="backdrop" aria-hidden="true" onClick={closeMenu} />}
      <main className="main-pane">
        <div className="mobile-bar">
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="sidebar"
            onClick={() => (menuOpen ? closeMenu() : setMenuOpenedAt(view))}
          >
            <span aria-hidden="true">☰</span> メニュー
          </button>
        </div>
        {connection === 'closed' && (
          <div className="banner warning" role="status">
            接続が切れました。つなぎ直しています…
          </div>
        )}
        {view?.kind === 'channel' && (
          <ChannelView key={view.channelId} channelId={view.channelId} />
        )}
        {view?.kind === 'mentions' && <MentionsView />}
        {view?.kind === 'search' && <SearchView key={view.query} query={view.query} />}
        {view?.kind === 'admin' && <AdminView />}
        {!view && <div className="empty">チャンネルを選んでください</div>}
      </main>
      {thread && <ThreadPanel />}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="閉じる" onClick={clearError}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
