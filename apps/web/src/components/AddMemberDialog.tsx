import type { UserProfile } from '@chat/shared';
import { useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { Dialog } from './Dialog.tsx';

interface Props {
  channelId: string;
  members: UserProfile[];
  onClose: () => void;
  onAdded: (user: UserProfile) => void;
  onError: (e: unknown) => void;
}

export function AddMemberDialog({ channelId, members, onClose, onAdded, onError }: Props) {
  const { state, api } = useChat();
  const [filter, setFilter] = useState('');
  const memberIds = new Set(members.map((m) => m.id));
  const candidates = Object.values(state.users)
    .filter((u) => !memberIds.has(u.id))
    .filter((u) => u.displayName.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ja'));

  return (
    <Dialog title="チャンネルに人を追加" onClose={onClose}>
      <label className="form">
        名前で絞り込む
        <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      {candidates.length === 0 ? (
        <p className="muted">追加できる人はいません。</p>
      ) : (
        <ul className="plain-list">
          {candidates.map((user) => (
            <li key={user.id} className="browse-item">
              <span>{user.displayName}</span>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  try {
                    await api.addMember(channelId, user.id);
                    onAdded(user);
                  } catch (e) {
                    onError(e);
                  }
                }}
              >
                追加
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
