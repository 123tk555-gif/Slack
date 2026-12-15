import type { ChannelSummary, UserProfile } from '@chat/shared';
import { useState } from 'react';
import { useChat } from '../ChatContext.tsx';
import { Dialog } from './Dialog.tsx';

interface Props {
  channel: ChannelSummary;
  members: UserProfile[];
  onClose: () => void;
  onRemoved: (userId: string) => void;
}

/**
 * チャンネルの参加者の一覧。チャンネルを作った人と管理者は、ほかの参加者を外せる
 * （#general からは外せない）
 */
export function MembersDialog({ channel, members, onClose, onRemoved }: Props) {
  const { state, api, showError } = useChat();
  const { me } = state;
  const [busy, setBusy] = useState<string | null>(null);
  const canRemove =
    channel.name !== 'general' && (channel.createdBy === me.id || me.role === 'admin');

  async function remove(user: UserProfile) {
    if (!window.confirm(`${user.displayName}さんを #${channel.name} から外しますか？`)) return;
    setBusy(user.id);
    try {
      await api.removeMember(channel.id, user.id);
      onRemoved(user.id);
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog title={`#${channel.name} の参加者（${members.length} 人）`} onClose={onClose}>
      <ul className="plain-list">
        {members.map((user) => (
          <li key={user.id} className="browse-item">
            <span>
              {user.displayName}
              {user.id === channel.createdBy && <span className="tag">作成者</span>}
              {user.id === me.id && <span className="tag">あなた</span>}
            </span>
            {canRemove && user.id !== me.id && (
              <button
                type="button"
                className="danger"
                disabled={busy === user.id}
                onClick={() => void remove(user)}
              >
                外す
              </button>
            )}
          </li>
        ))}
      </ul>
      {canRemove && <p className="muted small">外された人は、このチャンネルを読めなくなります。</p>}
    </Dialog>
  );
}
