import { describe, expect, it } from 'vitest';
import { LocalIdentity } from './identity.ts';

async function invited(identity: LocalIdentity, inviteCode = 'inv-abcdefgh') {
  const { userId, temporaryPassword } = await identity.createUser({
    email: 'taro@example.com',
    inviteCode,
  });
  return { userId, temporaryPassword: temporaryPassword! };
}

function session(result: ReturnType<LocalIdentity['login']>): string {
  if (result.kind !== 'new_password_required') throw new Error(`想定外: ${result.kind}`);
  return result.session;
}

describe('LocalIdentity（本番の Cognito と同じ流れ）', () => {
  it('招待コードで初回ログインし、ユーザーID とパスワードを決めると、次からはその ID で入れる', async () => {
    const identity = new LocalIdentity();
    const { userId, temporaryPassword } = await invited(identity);

    const first = identity.login('inv-abcdefgh', temporaryPassword);
    const done = identity.completeNewPassword(session(first), 'new-password', 'Taro.Y');
    expect(done).toMatchObject({ kind: 'ok', userId, loginId: 'taro.y' });

    expect(identity.login('taro.y', 'new-password')).toMatchObject({ kind: 'ok' });
    expect(identity.login('TARO.Y', 'new-password')).toMatchObject({ kind: 'ok' });
  });

  it('メールアドレスではログインできない', async () => {
    const identity = new LocalIdentity();
    const { temporaryPassword } = await invited(identity);
    expect(identity.login('taro@example.com', temporaryPassword)).toEqual({
      kind: 'failed',
      message: 'ユーザーIDかパスワードが違います',
    });
  });

  it('ほかの人が使っているユーザーID は選べない', async () => {
    const identity = new LocalIdentity();
    const a = await invited(identity, 'inv-aaaaaaaa');
    const b = await invited(identity, 'inv-bbbbbbbb');
    identity.completeNewPassword(
      session(identity.login('inv-aaaaaaaa', a.temporaryPassword)),
      'password-a',
      'taro',
    );

    const s = session(identity.login('inv-bbbbbbbb', b.temporaryPassword));
    expect(identity.completeNewPassword(s, 'password-b', 'taro')).toEqual({
      kind: 'failed',
      message: 'このユーザーIDはすでに使われています',
    });
    // 断られても、同じ手続きのまま別の ID でやり直せる
    expect(identity.completeNewPassword(s, 'password-b', 'jiro')).toMatchObject({ kind: 'ok' });
  });

  it('形の正しくないユーザーID は選べない', async () => {
    const identity = new LocalIdentity();
    const { temporaryPassword } = await invited(identity);
    const s = session(identity.login('inv-abcdefgh', temporaryPassword));
    expect(identity.completeNewPassword(s, 'new-password', 'inv-mine')).toMatchObject({
      kind: 'failed',
    });
  });

  it('止めるとログインできず、配ったトークンも使えなくなる。再開すると入れる', async () => {
    const identity = new LocalIdentity();
    const { userId, temporaryPassword } = await invited(identity);
    const ok = identity.completeNewPassword(
      session(identity.login('inv-abcdefgh', temporaryPassword)),
      'new-password',
      'taro',
    );
    if (ok.kind !== 'ok') throw new Error('ログインできない');

    await identity.setEnabled({ id: userId, inviteCode: 'inv-abcdefgh' }, false);
    expect(identity.verify(ok.token)).toBeNull();
    expect(identity.login('taro', 'new-password')).toEqual({
      kind: 'failed',
      message: 'このアカウントは停止されています。管理者に連絡してください',
    });

    await identity.setEnabled({ id: userId, inviteCode: 'inv-abcdefgh' }, true);
    expect(identity.login('taro', 'new-password')).toMatchObject({ kind: 'ok' });
  });
});
