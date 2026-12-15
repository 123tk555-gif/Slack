import type { Message } from '@chat/shared';
import { useChat } from '../ChatContext.tsx';
import { formatDateTime } from '../time.ts';
import { MessageText } from './MessageText.tsx';

export interface ResultItem {
  message: Message;
  channelName: string;
}

/** メンション一覧と検索結果で使う一覧。押すとそのチャンネル（返信ならスレッド）を開く */
export function ResultList({ items, empty }: { items: ResultItem[]; empty: string }) {
  const { state, setView, openThread } = useChat();

  if (items.length === 0) return <p className="empty">{empty}</p>;

  return (
    <ul className="result-list">
      {items.map(({ message, channelName }) => (
        <li key={message.id}>
          <button
            type="button"
            className="result-item"
            onClick={() => {
              setView({ kind: 'channel', channelId: message.channelId });
              openThread(message.channelId, message.parentId ?? message.id);
            }}
          >
            <div className="result-meta">
              <span># {channelName}</span>
              {message.parentId && <span className="tag">スレッドの返信</span>}
              <strong>{state.users[message.authorId]?.displayName ?? '削除された利用者'}</strong>
              <time dateTime={message.createdAt}>{formatDateTime(message.createdAt)}</time>
            </div>
            <MessageText text={message.text} />
          </button>
        </li>
      ))}
    </ul>
  );
}
