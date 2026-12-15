import { useRef } from 'react';

/** プライバシーポリシーのひな形。運用を始める前に、顧客企業の内容に合わせて直すこと */
export function PrivacyPolicyLink() {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="link-button" onClick={() => ref.current?.showModal()}>
        プライバシーポリシー
      </button>
      <dialog ref={ref} className="dialog" aria-labelledby="privacy-title">
        <h2 id="privacy-title">プライバシーポリシー（ひな形）</h2>
        <div className="policy-body">
          <h3>1. 取得する情報</h3>
          <p>
            ログインに使うメールアドレス、表示名、あなたが投稿したメッセージ・リアクションを保存します。
            アクセス解析や広告のために、利用者の情報を外部へ送ることはありません。
          </p>
          <h3>2. 利用目的</h3>
          <p>社内の連絡手段としてこのチャットを提供するためだけに使います。</p>
          <h3>3. 通信の秘密</h3>
          <p>
            非公開チャンネルの内容は、そのチャンネルの参加者だけが読めます。管理者であっても、参加していない非公開チャンネルの内容は読めません。
          </p>
          <h3>4. 削除</h3>
          <p>
            退職などでアカウントが不要になったときは、管理者が削除します。削除したアカウントではログインできなくなります。
          </p>
          <h3>5. 問い合わせ先</h3>
          <p>（ここに顧客企業の担当部署と連絡先を記入してください）</p>
        </div>
        <form method="dialog">
          <button className="primary">閉じる</button>
        </form>
      </dialog>
    </>
  );
}
