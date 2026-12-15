import { useEffect, useRef, type ReactNode } from 'react';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** 画面の上に重ねて出す窓。Esc や「閉じる」で閉じ、開いている間は後ろを操作できない */
export function Dialog({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  // 片付けで close() を呼ぶと close の合図で onClose が走り、開いた直後に閉じてしまう。
  // 要素ごと取り除かれれば閉じた扱いになるので、ここでは開くだけにする
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} className="dialog" aria-label={title} onClose={onClose}>
      <div className="dialog-header">
        <h2>{title}</h2>
        <button type="button" className="icon-button" aria-label="閉じる" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
