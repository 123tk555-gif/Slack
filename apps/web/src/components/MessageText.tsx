import { splitMentions } from '@chat/shared';
import { Fragment } from 'react';
import { useChat } from '../ChatContext.tsx';

const URL_PATTERN = /(https?:\/\/[^\s<>"']+)/g;

/** 文字の中の URL をリンクにする。React が文字をエスケープするので、HTML は入り込まない */
function linkify(text: string) {
  return text.split(URL_PATTERN).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

export function MessageText({ text }: { text: string }) {
  const { state } = useChat();
  return (
    <div className="message-text">
      {splitMentions(text).map((segment, i) => {
        if (segment.kind === 'text') return <Fragment key={i}>{linkify(segment.text)}</Fragment>;
        const name = state.users[segment.userId]?.displayName ?? '不明な利用者';
        const isMe = segment.userId === state.me.id;
        return (
          <span key={i} className={`mention ${isMe ? 'me' : ''}`}>
            @{name}
          </span>
        );
      })}
    </div>
  );
}
