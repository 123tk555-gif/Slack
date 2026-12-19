import { LIMITS, type UserProfile } from '@chat/shared';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { mentionQueryAt, toWireText } from '../mentionInput.ts';

interface Props {
  placeholder: string;
  /** メンションの候補（チャンネルの参加者） */
  candidates: UserProfile[];
  onSubmit: (text: string) => Promise<boolean>;
  initialText?: string;
  initialPicked?: Map<string, string>;
  onCancel?: () => void;
  submitLabel?: string;
  autoFocus?: boolean;
}

/**
 * メッセージの入力欄。Enter で送信、Shift+Enter で改行。
 * 日本語入力の変換を確定する Enter では送信しない。
 */
export function Composer({
  placeholder,
  candidates,
  onSubmit,
  initialText = '',
  initialPicked,
  onCancel,
  submitLabel = '送信',
  autoFocus,
}: Props) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [highlight, setHighlight] = useState(0);
  const picked = useRef(new Map(initialPicked));
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  const matches = mention
    ? candidates
        .filter((u) => u.displayName.toLowerCase().includes(mention.query.toLowerCase()))
        .slice(0, 8)
    : [];
  const showList = mention !== null && matches.length > 0;

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  // メンションを選んだ後のカーソルの位置。新しい文字が画面に入った直後（次の入力より前）に置く。
  // requestAnimationFrame まで待つと、その間に打った文字の後ろにカーソルが戻され、文字の順番が崩れる
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const pos = pendingCaret.current;
    const el = ref.current;
    if (pos === null || !el) return;
    pendingCaret.current = null;
    el.focus();
    el.setSelectionRange(pos, pos);
  }, [text]);

  // 入力に合わせて高さを伸ばす
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  function updateMention(value: string, caret: number) {
    setMention(mentionQueryAt(value, caret));
    setHighlight(0);
  }

  function pick(user: UserProfile) {
    if (!mention) return;
    const insert = `@${user.displayName} `;
    const caret = mention.start + 1 + mention.query.length;
    const next = text.slice(0, mention.start) + insert + text.slice(caret);
    picked.current.set(user.displayName, user.id);
    pendingCaret.current = mention.start + insert.length;
    setText(next);
    setMention(null);
  }

  async function submit() {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    const ok = await onSubmit(toWireText(trimmed, picked.current));
    setBusy(false);
    if (ok) {
      setText('');
      picked.current.clear();
      ref.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 日本語入力の変換中は、Enter などのキーを変換に使わせる
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (showList) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setHighlight((h) => (h + step + matches.length) % matches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(matches[highlight] ?? matches[0]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  const remaining = LIMITS.messageText - text.length;

  return (
    <div className="composer">
      {showList && (
        <ul className="mention-list" id={listId} role="listbox" aria-label="メンションする相手">
          {matches.map((user, i) => (
            <li
              key={user.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === highlight}
              className={i === highlight ? 'highlight' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(user);
              }}
            >
              @{user.displayName}
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label={placeholder}
        maxLength={LIMITS.messageText}
        role="combobox"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList ? `${listId}-${highlight}` : undefined}
        aria-autocomplete="list"
        onChange={(e) => {
          setText(e.target.value);
          updateMention(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onClick={(e) => updateMention(text, e.currentTarget.selectionStart)}
        onBlur={() => setMention(null)}
      />
      <div className="composer-footer">
        <span className="hint">
          Enter で{submitLabel}・Shift+Enter で改行・@ でメンション
          {remaining < 200 && <span className="warning-text">（残り {remaining} 文字）</span>}
        </span>
        <div className="composer-buttons">
          {onCancel && (
            <button type="button" onClick={onCancel}>
              やめる
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={busy || text.trim() === ''}
            onClick={() => void submit()}
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
