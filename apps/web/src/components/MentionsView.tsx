import type { MentionItem } from '@chat/shared';
import { useEffect, useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { ResultList } from './ResultList.tsx';

export function MentionsView() {
  const { api, showError } = useChat();
  const [items, setItems] = useState<MentionItem[] | null>(null);

  useEffect(() => {
    api.mentions().then(setItems).catch(showError);
  }, [api, showError]);

  return (
    <section className="list-view" aria-labelledby="mentions-title">
      <header className="pane-header">
        <h2 id="mentions-title">メンション</h2>
      </header>
      <div className="list-body">
        {items === null ? (
          <p className="muted">読み込み中…</p>
        ) : (
          <ResultList items={items} empty="あなたへのメンションはまだありません。" />
        )}
      </div>
    </section>
  );
}
