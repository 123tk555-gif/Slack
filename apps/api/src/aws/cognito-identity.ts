import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { conflict } from '../errors.ts';
import type { IdentityAdmin } from '../ports.ts';

/**
 * Cognito のアカウントを、管理者の操作で作る・消す。
 * 作ると Cognito が仮パスワードをメールで送る（画面には返さない）
 */
export class CognitoIdentity implements IdentityAdmin {
  private readonly client = new CognitoIdentityProviderClient({});

  constructor(private readonly userPoolId: string) {}

  async createUser(email: string) {
    try {
      const res = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: email,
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
        throw conflict('このメールアドレスはすでに招待されています');
      }
      throw error;
    }
  }

  async deleteUser(user: { id: string; email: string }) {
    try {
      await this.client.send(
        new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: user.email }),
      );
    } catch (error) {
      // すでに消えていれば、それでよい
      if (!(error instanceof UserNotFoundException)) throw error;
    }
  }
}
