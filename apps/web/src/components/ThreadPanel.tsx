import type { UserProfile } from '@chat/shared';
import { useEffect, useRef, useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { Composer } from './Composer.tsx';
import { MessageItem } from './MessageItem.tsx';

/** 右側のスレッド表示。親メッセージと返信の一覧、返信の入力欄 */
export function ThreadPanel() {
  const { state, api, send, closeThread } = useChat();
  const thread = state.thread!;
  const channel = state.channels.find((c) => c.id === thread.channelId);
  const [members, setMembers] = useState<UserProfile[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api
      .members(thread.channelId)
      .then(setMembers)
      .catch(() => setMembers([]));
  }, [api, thread.channelId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread.replies.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeThread();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeThread]);

  return (
    <aside className="thread-pane" aria-labelledby="thread-title">
      <header className="pane-header">
        <div>
          <h2 id="thread-title">スレッド</h2>
          {channel && <p className="muted small"># {channel.name}</p>}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="スレッドを閉じる"
          onClick={closeThread}
        >
          ×
        </button>
      </header>
      <div className="message-list" ref={listRef} role="log" aria-live="polite" aria-label="返信">
        {!thread.parent ? (
          <p className="muted">読み込み中…</p>
        ) : (
          <>
            <MessageItem message={thread.parent} candidates={members} inThread />
            <div className="date-divider" role="separator">
              <span>返信 {thread.replies.length} 件</span>
            </div>
            {thread.replies.map((reply) => (
              <MessageItem key={reply.id} message={reply} candidates={members} inThread />
            ))}
          </>
        )}
      </div>
      {thread.parent && !thread.parent.deleted && (
        <Composer
          key={thread.parentId}
          placeholder="スレッドに返信"
          candidates={members.filter((m) => m.id !== state.me.id)}
          autoFocus
          onSubmit={(text) => send(thread.channelId, text, thread.parentId)}
        />
      )}
    </aside>
  );
}
