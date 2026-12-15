import { useEffect } from 'react';
import { useChat } from '../ChatContext.tsx';
import { Dialog } from './Dialog.tsx';

/** 参加していない公開チャンネルを探して参加する */
export function BrowseChannelsDialog({ onClose }: { onClose: () => void }) {
  const { state, joinChannel, refreshChannels } = useChat();
  const others = state.channels.filter((c) => !c.isMember && c.visibility === 'public');

  useEffect(() => {
    void refreshChannels();
  }, [refreshChannels]);

  return (
    <Dialog title="チャンネルを探す" onClose={onClose}>
      {others.length === 0 ? (
        <p className="muted">参加していない公開チャンネルはありません。</p>
      ) : (
        <ul className="plain-list">
          {others.map((c) => (
            <li key={c.id} className="browse-item">
              <div>
                <strong># {c.name}</strong>
                {c.description && <p className="muted">{c.description}</p>}
              </div>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  await joinChannel(c.id);
                  onClose();
                }}
              >
                参加する
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
