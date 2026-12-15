import { useChat } from '../ChatContext.tsx';
import { AdminView } from './AdminView.tsx';
import { ChannelView } from './ChannelView.tsx';
import { MentionsView } from './MentionsView.tsx';
import { SearchView } from './SearchView.tsx';
import { Sidebar } from './Sidebar.tsx';
import { ThreadPanel } from './ThreadPanel.tsx';

export function ChatLayout() {
  const { state, error, clearError } = useChat();
  const { view, thread, connection } = state;

  return (
    <div className={`layout ${thread ? 'with-thread' : ''}`}>
      <Sidebar />
      <main className="main-pane">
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
