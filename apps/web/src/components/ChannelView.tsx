import type { UserProfile } from '@chat/shared';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { formatDate, sameDay } from '../time.ts';
import { AddMemberDialog } from './AddMemberDialog.tsx';
import { Composer } from './Composer.tsx';
import { MembersDialog } from './MembersDialog.tsx';
import { MessageItem } from './MessageItem.tsx';

/** 一番下からこの距離以内を見ていれば、新しいメッセージが来たときに下までスクロールする */
const STICK_TO_BOTTOM_PX = 120;

export function ChannelView({ channelId }: { channelId: string }) {
  const { state, api, send, loadOlder, leaveChannel, showError } = useChat();
  const channel = state.channels.find((c) => c.id === channelId);
  const page = state.messages[channelId];
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [adding, setAdding] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prevHeight = useRef<number | null>(null);

  // 参加者（メンションの候補）。チャンネル一覧が変わったら（参加・退出）読み直す
  useEffect(() => {
    api
      .members(channelId)
      .then(setMembers)
      .catch(() => setMembers([]));
  }, [api, channelId, state.channels]);

  // 新しいメッセージでは下へ、古いメッセージを読み込んだときは見ていた位置を保つ
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (prevHeight.current !== null) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
      prevHeight.current = null;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [page?.items]);

  if (!channel) return <div className="empty">チャンネルが見つかりません</div>;

  async function older() {
    prevHeight.current = listRef.current?.scrollHeight ?? null;
    setLoadingOlder(true);
    await loadOlder(channelId);
    setLoadingOlder(false);
  }

  const items = page?.items ?? [];

  return (
    <section className="channel-view" aria-labelledby="channel-title">
      <header className="pane-header">
        <div>
          <h2 id="channel-title">
            <span aria-hidden="true">{channel.visibility === 'private' ? '🔒 ' : '# '}</span>
            {channel.name}
            {channel.visibility === 'private' && <span className="tag">非公開</span>}
          </h2>
          {channel.description && <p className="muted small">{channel.description}</p>}
        </div>
        <div className="pane-header-actions">
          <button type="button" onClick={() => setShowMembers(true)}>
            参加者 {members.length} 人
          </button>
          <button type="button" onClick={() => setAdding(true)}>
            人を追加
          </button>
          {channel.name !== 'general' && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`#${channel.name} から退出しますか？`)) {
                  void leaveChannel(channelId);
                }
              }}
            >
              退出
            </button>
          )}
        </div>
      </header>

      <div
        className="message-list"
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-label={`#${channel.name} のメッセージ`}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_TO_BOTTOM_PX;
        }}
      >
        {page?.nextCursor && (
          <div className="load-older">
            <button type="button" onClick={() => void older()} disabled={loadingOlder}>
              {loadingOlder ? '読み込み中…' : '前のメッセージを読む'}
            </button>
          </div>
        )}
        {page && items.length === 0 && (
          <p className="empty">まだメッセージはありません。最初のメッセージを送ってみましょう。</p>
        )}
        {items.map((message, i) => {
          const prev = items[i - 1];
          const newDay = !prev || !sameDay(prev.createdAt, message.createdAt);
          return (
            <Fragment key={message.id}>
              {newDay && (
                <div className="date-divider" role="separator">
                  <span>{formatDate(message.createdAt)}</span>
                </div>
              )}
              <MessageItem message={message} candidates={members} />
            </Fragment>
          );
        })}
      </div>

      <Composer
        key={channelId}
        placeholder={`#${channel.name} へのメッセージ`}
        candidates={members.filter((m) => m.id !== state.me.id)}
        autoFocus
        onSubmit={async (text) => {
          atBottom.current = true;
          return send(channelId, text);
        }}
      />

      {showMembers && (
        <MembersDialog
          channel={channel}
          members={members}
          onClose={() => setShowMembers(false)}
          onRemoved={(userId) => setMembers((m) => m.filter((u) => u.id !== userId))}
        />
      )}
      {adding && (
        <AddMemberDialog
          channelId={channelId}
          members={members}
          onClose={() => setAdding(false)}
          onAdded={(user) => setMembers((m) => [...m, user])}
          onError={showError}
        />
      )}
    </section>
  );
}
