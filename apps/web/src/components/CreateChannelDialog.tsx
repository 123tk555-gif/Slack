import { LIMITS, type ChannelVisibility } from '@chat/shared';
import { useState, type FormEvent } from 'react';
import { useChat } from '../ChatContext.tsx';
import { Dialog } from './Dialog.tsx';

export function CreateChannelDialog({ onClose }: { onClose: () => void }) {
  const { createChannel } = useChat();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<ChannelVisibility>('public');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const ok = await createChannel({ name: name.trim(), description, visibility });
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <Dialog title="チャンネルを作る" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>
          名前
          <input
            required
            autoFocus
            maxLength={LIMITS.channelName}
            pattern="[\p{L}\p{N}_\-]+"
            title="文字・数字・「-」「_」だけが使えます（空白は使えません）"
            placeholder="例：営業-東京"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          説明（任意）
          <input
            maxLength={LIMITS.channelDescription}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <fieldset>
          <legend>公開範囲</legend>
          <label className="radio">
            <input
              type="radio"
              name="visibility"
              checked={visibility === 'public'}
              onChange={() => setVisibility('public')}
            />
            公開：社内の誰でも見つけて参加できる
          </label>
          <label className="radio">
            <input
              type="radio"
              name="visibility"
              checked={visibility === 'private'}
              onChange={() => setVisibility('private')}
            />
            非公開：招待した人だけが見られる（管理者も、参加しなければ読めません）
          </label>
        </fieldset>
        <div className="form-actions">
          <button type="button" onClick={onClose}>
            やめる
          </button>
          <button className="primary" type="submit" disabled={busy}>
            作る
          </button>
        </div>
      </form>
    </Dialog>
  );
}
