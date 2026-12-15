export type SignInResult = { kind: 'signed_in' } | { kind: 'new_password_required' };

/** ログインの仕組み。ローカルは開発用サーバー、本番は Cognito を使う */
export interface AuthClient {
  /** 前回のログインが残っていれば true */
  restore(): Promise<boolean>;
  /** name はユーザーID。まだ決めていない人は招待コード */
  signIn(name: string, password: string): Promise<SignInResult>;
  /** 招待後の初回ログインで、自分のユーザーID とパスワードを決める */
  completeNewPassword(newPassword: string, loginId: string): Promise<void>;
  signOut(): Promise<void>;
  /** API に付けるトークン。ログインしていなければ null */
  getToken(): Promise<string | null>;
}

export class AuthError extends Error {
  override name = 'AuthError';
}

export const MIN_PASSWORD_LENGTH = 8;
