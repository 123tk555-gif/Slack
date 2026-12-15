import { REACTION_EMOJIS, type Message, type UserProfile } from '@chat/shared';
import { useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { toEditableText } from '../mentionInput.ts';
import { formatDateTime, formatTime } from '../time.ts';
import { Composer } from './Composer.tsx';
import { MessageText } from './MessageText.tsx';

interface Props {
  message: Message;
  /** メンションの候補（編集のとき使う） */
  candidates: UserProfile[];
  /** スレッドの中で表示しているときは、返信ボタンを出さない */
  inThread?: boolean;
}

export function MessageItem({ message, candidates, inThread = false }: Props) {
  const { state, openThread, edit, remove, react } = useChat();
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState(false);
  const author = state.users[message.authorId]?.displayName ?? '削除された利用者';
  const mine = message.authorId === state.me.id;
  const nameOf = (id: string) => state.users[id]?.displayName ?? '削除された利用者';

  if (message.deleted) {
    return (
      <article className="message deleted">
        <p className="muted">このメッセージは削除されました</p>
        {!inThread && message.replyCount > 0 && (
          <ThreadLink message={message} onOpen={() => openThread(message.channelId, message.id)} />
        )}
      </article>
    );
  }

  const editable = editing ? toEditableText(message.text, state.users) : null;

  return (
    <article className={`message ${mine ? 'mine' : ''}`} aria-label={`${author}のメッセージ`}>
      <header className="message-header">
        <strong className="author">{author}</strong>
        <time dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>
          {formatTime(message.createdAt)}
        </time>
        {message.editedAt && <span className="muted small">（編集済み）</span>}
      </header>

      {editable ? (
        <Composer
          placeholder="メッセージを編集"
          candidates={candidates}
          initialText={editable.text}
          initialPicked={editable.picked}
          submitLabel="保存"
          autoFocus
          onCancel={() => setEditing(false)}
          onSubmit={async (text) => {
            const ok = await edit(message, text);
            if (ok) setEditing(false);
            return ok;
          }}
        />
      ) : (
        <MessageText text={message.text} />
      )}

      {Object.keys(message.reactions).length > 0 && (
        <ul className="reactions" aria-label="リアクション">
          {Object.entries(message.reactions).map(([emoji, userIds]) => {
            const reacted = userIds.includes(state.me.id);
            const names = userIds.map(nameOf).join('、');
            return (
              <li key={emoji}>
                <button
                  type="button"
                  className={`reaction ${reacted ? 'reacted' : ''}`}
                  aria-pressed={reacted}
                  aria-label={`${emoji} ${userIds.length} 人（${names}）`}
                  title={names}
                  onClick={() => void react(message, emoji)}
                >
                  <span aria-hidden="true">{emoji}</span> {userIds.length}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {!inThread && message.replyCount > 0 && (
        <ThreadLink message={message} onOpen={() => openThread(message.channelId, message.id)} />
      )}

      {!editing && (
        <div className="message-actions" role="toolbar" aria-label="メッセージの操作">
          <button
            type="button"
            className="icon-button"
            aria-label="リアクションする"
            aria-expanded={picker}
            onClick={() => setPicker((v) => !v)}
          >
            ☺
          </button>
          {!inThread && (
            <button
              type="button"
              className="icon-button"
              aria-label="スレッドで返信"
              onClick={() => openThread(message.channelId, message.id)}
            >
              💬
            </button>
          )}
          {mine && (
            <>
              <button
                type="button"
                className="icon-button"
                aria-label="編集"
                onClick={() => setEditing(true)}
              >
                ✎
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="削除"
                onClick={() => {
                  if (window.confirm('このメッセージを削除しますか？')) void remove(message);
                }}
              >
                🗑
              </button>
            </>
          )}
        </div>
      )}

      {picker && (
        <div className="emoji-picker" role="group" aria-label="絵文字を選ぶ">
          {REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="icon-button"
              aria-label={`${emoji} を付ける`}
              onClick={() => {
                setPicker(false);
                void react(message, emoji);
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function ThreadLink({ message, onOpen }: { message: Message; onOpen: () => void }) {
  return (
    <button type="button" className="thread-link" onClick={onOpen}>
      返信 {message.replyCount} 件
      {message.lastReplyAt && (
        <span className="muted small"> ・最終返信 {formatTime(message.lastReplyAt)}</span>
      )}
    </button>
  );
}
