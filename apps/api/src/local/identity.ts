import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { loginIdSchema } from '@chat/shared';
import type { IdentityAdmin } from '../ports.ts';

interface Account {
  userId: string;
  inviteCode: string;
  loginId: string | null;
  passwordHash: Buffer;
  salt: Buffer;
  mustChangePassword: boolean;
  disabled: boolean;
}

export type LoginResult =
  | { kind: 'ok'; token: string; userId: string; loginId: string }
  | { kind: 'new_password_required'; session: string }
  | { kind: 'failed'; message: string };

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_TTL_MS = 10 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 8;
const WRONG = 'ユーザーIDかパスワードが違います';

function hash(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32);
}

/**
 * ローカル開発用のログイン。本番の Cognito と同じく、招待された人は
 * 招待コードと仮パスワードでログインし、そこで自分のユーザーID とパスワードを決める。
 * 2 回目からはユーザーID でログインする（メールアドレスではログインできない）。
 */
export class LocalIdentity implements IdentityAdmin {
  private accounts = new Map<string, Account>();
  private tokens = new Map<string, { userId: string; expiresAt: number }>();
  private sessions = new Map<string, { userId: string; expiresAt: number }>();

  async createUser({ inviteCode }: { email: string; inviteCode: string }) {
    const temporaryPassword = randomBytes(9).toString('base64url');
    const userId = randomUUID();
    this.accounts.set(userId, {
      userId,
      inviteCode,
      loginId: null,
      ...this.secret(temporaryPassword),
      mustChangePassword: true,
      disabled: false,
    });
    return { userId, temporaryPassword };
  }

  async deleteUser({ id }: { id: string; inviteCode: string }) {
    this.accounts.delete(id);
    this.revoke(id);
  }

  /** Cognito の AdminDisableUser / AdminEnableUser と同じ。止めるときはログインも取り消す */
  async setEnabled({ id }: { id: string; inviteCode: string }, enabled: boolean) {
    const account = this.accounts.get(id);
    if (account) account.disabled = !enabled;
    if (!enabled) this.revoke(id);
  }

  private revoke(userId: string) {
    for (const [token, entry] of this.tokens) {
      if (entry.userId === userId) this.tokens.delete(token);
    }
  }

  /** 開発用の初期データで、ユーザーID とパスワードを決めた状態にする */
  setCredentials(userId: string, loginId: string, password: string) {
    const account = this.accounts.get(userId);
    if (!account) throw new Error('account_not_found');
    Object.assign(account, { loginId, ...this.secret(password), mustChangePassword: false });
  }

  private secret(password: string) {
    const salt = randomBytes(16);
    return { salt, passwordHash: hash(password, salt) };
  }

  /** ユーザーID か、まだ ID を決めていない人は招待コードで探す（Cognito と同じく大文字小文字は区別しない） */
  private find(name: string): Account | undefined {
    const key = name.trim().toLowerCase();
    return [...this.accounts.values()].find(
      (a) => a.loginId === key || a.inviteCode.toLowerCase() === key,
    );
  }

  login(name: string, password: string): LoginResult {
    const account = this.find(name);
    if (!account || !timingSafeEqual(hash(password, account.salt), account.passwordHash)) {
      return { kind: 'failed', message: WRONG };
    }
    if (account.disabled) {
      return {
        kind: 'failed',
        message: 'このアカウントは停止されています。管理者に連絡してください',
      };
    }
    if (account.mustChangePassword || !account.loginId) {
      const session = randomBytes(24).toString('base64url');
      this.sessions.set(session, {
        userId: account.userId,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      return { kind: 'new_password_required', session };
    }
    return this.signedIn(account);
  }

  completeNewPassword(session: string, newPassword: string, loginId: string): LoginResult {
    const entry = this.sessions.get(session);
    const account = entry ? this.accounts.get(entry.userId) : undefined;
    if (!entry || entry.expiresAt < Date.now() || !account) {
      this.sessions.delete(session);
      return { kind: 'failed', message: 'もう一度ログインしてください' };
    }
    const parsed = loginIdSchema.safeParse(loginId);
    if (!parsed.success) {
      return { kind: 'failed', message: parsed.error.issues[0]?.message ?? '不正なユーザーIDです' };
    }
    const taken = this.find(parsed.data);
    if (taken && taken.userId !== account.userId) {
      return { kind: 'failed', message: 'このユーザーIDはすでに使われています' };
    }
    this.sessions.delete(session);
    Object.assign(account, {
      loginId: parsed.data,
      ...this.secret(newPassword),
      mustChangePassword: false,
    });
    return this.signedIn(account);
  }

  logout(token: string) {
    this.tokens.delete(token);
  }

  /** トークンが有効なら、利用者 ID とユーザーID を返す */
  verify(token: string | undefined): { userId: string; loginId: string | null } | null {
    if (!token) return null;
    const entry = this.tokens.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      this.tokens.delete(token);
      return null;
    }
    return { userId: entry.userId, loginId: this.accounts.get(entry.userId)?.loginId ?? null };
  }

  private signedIn(account: Account): LoginResult {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { userId: account.userId, expiresAt: Date.now() + TOKEN_TTL_MS });
    return { kind: 'ok', token, userId: account.userId, loginId: account.loginId ?? '' };
  }
}
