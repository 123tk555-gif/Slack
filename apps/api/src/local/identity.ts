import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IdentityAdmin } from '../ports.ts';

interface Account {
  userId: string;
  email: string;
  passwordHash: Buffer;
  salt: Buffer;
  mustChangePassword: boolean;
}

export type LoginResult =
  | { kind: 'ok'; token: string }
  | { kind: 'new_password_required'; session: string }
  | { kind: 'failed' };

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_TTL_MS = 10 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 8;

function hash(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32);
}

/**
 * ローカル開発用のログイン。本番の Cognito と同じく、招待された人は
 * 仮パスワードでログインしたあと、自分のパスワードを決める。
 */
export class LocalIdentity implements IdentityAdmin {
  private accounts = new Map<string, Account>();
  private tokens = new Map<string, { userId: string; expiresAt: number }>();
  private sessions = new Map<string, { userId: string; expiresAt: number }>();

  async createUser(email: string) {
    const temporaryPassword = randomBytes(9).toString('base64url');
    const userId = randomUUID();
    this.setAccount(userId, email, temporaryPassword, true);
    return { userId, temporaryPassword };
  }

  async deleteUser({ id: userId }: { id: string; email: string }) {
    for (const [email, account] of this.accounts) {
      if (account.userId === userId) this.accounts.delete(email);
    }
    for (const [token, entry] of this.tokens) {
      if (entry.userId === userId) this.tokens.delete(token);
    }
  }

  /** 開発用の初期データで、パスワードを決めた状態のアカウントを作る */
  setPassword(userId: string, email: string, password: string) {
    this.setAccount(userId, email, password, false);
  }

  private setAccount(userId: string, email: string, password: string, mustChange: boolean) {
    const salt = randomBytes(16);
    this.accounts.set(email.toLowerCase(), {
      userId,
      email,
      salt,
      passwordHash: hash(password, salt),
      mustChangePassword: mustChange,
    });
  }

  login(email: string, password: string): LoginResult {
    const account = this.accounts.get(email.trim().toLowerCase());
    if (!account) return { kind: 'failed' };
    const candidate = hash(password, account.salt);
    if (!timingSafeEqual(candidate, account.passwordHash)) return { kind: 'failed' };

    if (account.mustChangePassword) {
      const session = randomBytes(24).toString('base64url');
      this.sessions.set(session, {
        userId: account.userId,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      return { kind: 'new_password_required', session };
    }
    return { kind: 'ok', token: this.issueToken(account.userId) };
  }

  completeNewPassword(session: string, newPassword: string): LoginResult {
    const entry = this.sessions.get(session);
    this.sessions.delete(session);
    if (!entry || entry.expiresAt < Date.now()) return { kind: 'failed' };
    const account = [...this.accounts.values()].find((a) => a.userId === entry.userId);
    if (!account) return { kind: 'failed' };
    this.setAccount(account.userId, account.email, newPassword, false);
    return { kind: 'ok', token: this.issueToken(account.userId) };
  }

  logout(token: string) {
    this.tokens.delete(token);
  }

  /** トークンが有効なら利用者 ID を返す */
  verify(token: string | undefined): string | null {
    if (!token) return null;
    const entry = this.tokens.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      this.tokens.delete(token);
      return null;
    }
    return entry.userId;
  }

  private issueToken(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { userId, expiresAt: Date.now() + TOKEN_TTL_MS });
    return token;
  }
}
