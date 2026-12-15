import { CognitoAuth } from 'amazon-cognito-identity-js';
import type { AppConfig } from '../config.ts';
import { AuthError, type AuthClient, type SignInResult } from './types.ts';

type CognitoConfig = Extract<AppConfig, { authMode: 'cognito' }>;

function translate(error: unknown): AuthError {
  switch ((error as { name?: string } | null)?.name) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return new AuthError('ユーザーIDかパスワードが違います');
    case 'AliasExistsException':
      return new AuthError('このユーザーIDはすでに使われています');
    case 'InvalidParameterException':
      return new AuthError('入力した内容が正しくありません。ユーザーID の形を確かめてください');
    case 'InvalidPasswordException':
      return new AuthError('パスワードは 8 文字以上にしてください');
    case 'PasswordResetRequiredException':
      return new AuthError('パスワードの再設定が必要です。管理者に連絡してください');
    case 'TooManyRequestsException':
    case 'LimitExceededException':
      return new AuthError('試行回数が多すぎます。しばらく待ってからやり直してください');
    case 'NetworkError':
    case 'RequestTimeoutError':
      return new AuthError('ログインの窓口につながりません。通信環境を確かめてください');
    case 'SignInException':
      return new AuthError('もう一度ログインしてください');
    default:
      return new AuthError('ログインできませんでした');
  }
}

/**
 * 本番のログイン（Amazon Cognito）。自分で登録する機能はなく、管理者が招待した人だけが使える。
 * 招待された人は仮パスワードでログインし、最初に自分のパスワードを決める。
 */
export class CognitoAuthClient implements AuthClient {
  private readonly auth: CognitoAuth;

  constructor(config: CognitoConfig) {
    this.auth = new CognitoAuth({
      userPoolId: config.userPoolId,
      clientId: config.userPoolClientId,
    });
  }

  async restore() {
    return (await this.getToken()) !== null;
  }

  async signIn(name: string, password: string): Promise<SignInResult> {
    // 前のログインが残っていると signIn できないので、先に消す
    if ((await this.getToken()) !== null) await this.auth.signOut();
    try {
      const out = await this.auth.signIn({ username: name.trim().toLowerCase(), password });
      return this.next(out);
    } catch (e) {
      throw translate(e);
    }
  }

  async completeNewPassword(newPassword: string, loginId: string) {
    try {
      // 決めたユーザーID は preferred_username として登録され、次からのログインに使える
      const out = await this.auth.confirmSignIn({
        challengeResponse: newPassword,
        options: { userAttributes: { preferred_username: loginId } },
      });
      if (this.next(out).kind !== 'signed_in') throw new AuthError('ログインできませんでした');
    } catch (e) {
      throw e instanceof AuthError ? e : translate(e);
    }
  }

  private next(out: { isSignedIn: boolean; nextStep: { signInStep: string } }): SignInResult {
    if (out.isSignedIn) return { kind: 'signed_in' };
    if (out.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') {
      return { kind: 'new_password_required' };
    }
    // 多要素認証などは今回の構成では使わない
    throw new AuthError('この方法ではログインできません。管理者に連絡してください');
  }

  async signOut() {
    await this.auth.signOut();
  }

  /** API に付ける ID トークン。期限が近ければ自動で更新される */
  async getToken() {
    try {
      const { tokens } = await this.auth.fetchAuthSession();
      return tokens?.idToken?.toString() ?? null;
    } catch {
      return null;
    }
  }
}
