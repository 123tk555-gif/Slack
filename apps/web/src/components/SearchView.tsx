import type { SearchResult } from '@chat/shared';
import { useEffect, useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { ResultList } from './ResultList.tsx';

export function SearchView({ query }: { query: string }) {
  const { api, showError } = useChat();
  const [items, setItems] = useState<SearchResult[] | null>(null);

  useEffect(() => {
    api.search(query).then(setItems).catch(showError);
  }, [api, query, showError]);

  return (
    <section className="list-view" aria-labelledby="search-title">
      <header className="pane-header">
        <div>
          <h2 id="search-title">「{query}」の検索結果</h2>
          <p className="muted small">参加しているチャンネルのメッセージだけが対象です</p>
        </div>
      </header>
      <div className="list-body">
        {items === null ? (
          <p className="muted">検索中…</p>
        ) : (
          <ResultList items={items} empty="見つかりませんでした。" />
        )}
      </div>
    </section>
  );
}
