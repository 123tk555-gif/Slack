import { randomBytes } from 'node:crypto';

/** Crockford Base32。並べ替えたときに時刻順になる ID を作る */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;

function encodeTime(ms: number): string {
  let out = '';
  let rest = Math.floor(ms);
  for (let i = 0; i < TIME_LENGTH; i++) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** 作成時刻が先頭に入った 26 文字の ID。文字列の大小が作成順になる */
export function newId(at: Date = new Date()): string {
  const bytes = randomBytes(RANDOM_LENGTH);
  let random = '';
  for (const byte of bytes) random += ALPHABET[byte % 32];
  return encodeTime(at.getTime()) + random;
}

/** この時刻（ミリ秒単位）までに作られたどの ID よりも大きい値 */
export function idCeilingAt(iso: string): string {
  return encodeTime(Date.parse(iso)) + ALPHABET[31]!.repeat(RANDOM_LENGTH);
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** 招待コード（初回ログイン用）。読み間違えやすい文字（0/o、1/l/i）は使わない */
const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function newInviteCode(): string {
  let code = '';
  for (const byte of randomBytes(8)) code += INVITE_ALPHABET[byte % INVITE_ALPHABET.length];
  return `inv-${code}`;
}
