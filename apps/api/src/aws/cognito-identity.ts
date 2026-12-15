import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { conflict } from '../errors.ts';
import type { IdentityAdmin } from '../ports.ts';

/**
 * Cognito のアカウントを、管理者の操作で作る・消す。
 * Cognito 上の名前（username）は招待コードにする。作ると Cognito が、招待コードと仮パスワードを
 * メールで送る（画面には返さない）。本人は初回ログインでユーザーID（preferred_username）を決め、
 * 2 回目からはそれでログインする
 */
export class CognitoIdentity implements IdentityAdmin {
  private readonly client = new CognitoIdentityProviderClient({});

  constructor(private readonly userPoolId: string) {}

  async createUser({ email, inviteCode }: { email: string; inviteCode: string }) {
    try {
      const res = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: inviteCode,
          UserAttributes: [
            { Name: 'email', Value: email },
            // 管理者が社員のアドレスとして登録するので、確認済みとして扱う
            { Name: 'email_verified', Value: 'true' },
          ],
          DesiredDeliveryMediums: ['EMAIL'],
        }),
      );
      const sub = res.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
      if (!sub) throw new Error('cognito_sub_missing');
      return { userId: sub };
    } catch (error) {
      if (error instanceof UsernameExistsException) {
        // 招待コードがたまたま重なった（ほぼ起きない）。もう一度招待すれば別のコードになる
        throw conflict('招待できませんでした。もう一度お試しください');
      }
      throw error;
    }
  }

  /** 止めるときは、配ったログイン（リフレッシュトークン）も取り消す */
  async setEnabled(user: { id: string; inviteCode: string }, enabled: boolean) {
    const input = { UserPoolId: this.userPoolId, Username: user.inviteCode };
    if (enabled) {
      await this.client.send(new AdminEnableUserCommand(input));
      return;
    }
    await this.client.send(new AdminDisableUserCommand(input));
    await this.client.send(new AdminUserGlobalSignOutCommand(input));
  }

  async deleteUser(user: { id: string; inviteCode: string }) {
    try {
      await this.client.send(
        new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: user.inviteCode }),
      );
    } catch (error) {
      // すでに消えていれば、それでよい
      if (!(error instanceof UserNotFoundException)) throw error;
    }
  }
}
