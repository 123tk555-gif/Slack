import { describe, expect, it } from 'vitest';
import { deployedCommit, sameCommit, waitForCommit } from '../lib/wait-render.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';

/** 返す中身を順に並べた、偽の /health。時計も進める */
function fakeHealth(answers: ({ status: number; body: string } | Error)[]) {
  let clock = 0;
  let calls = 0;
  return {
    calls: () => calls,
    options: {
      timeoutMs: 60_000,
      intervalMs: 10_000,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      fetchHealth: async () => {
        const answer = answers[Math.min(calls++, answers.length - 1)]!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
}

const health = (commit: string | null) => ({
  status: 200,
  body: JSON.stringify({ ok: true, commit }),
});

describe('Render の入れ替わりを待つ', () => {
  it('/health から版を読む。読めなければ null', () => {
    expect(deployedCommit(JSON.stringify({ ok: true, commit: SHA }))).toBe(SHA);
    expect(deployedCommit(JSON.stringify({ ok: true, commit: null }))).toBeNull();
    expect(deployedCommit('<html>')).toBeNull();
  });

  it('短い形と長い形を同じとみなす。短すぎるものは比べない', () => {
    expect(sameCommit(SHA, SHA.slice(0, 7))).toBe(true);
    expect(sameCommit(SHA.toUpperCase(), SHA)).toBe(true);
    expect(sameCommit(SHA, 'fedcba9')).toBe(false);
    expect(sameCommit(SHA, '0')).toBe(false);
  });

  it('寝ている・作り直し中・古い版のあいだは待ち、新しい版になったら終わる', async () => {
    const fake = fakeHealth([
      new Error('fetch failed'),
      { status: 502, body: 'Bad Gateway' },
      health('fedcba9876543210fedcba9876543210fedcba98'),
      health(SHA),
    ]);
    expect(await waitForCommit(SHA, fake.options)).toBe(true);
    expect(fake.calls()).toBe(4);
  });

  it('上限まで入れ替わらなければ false', async () => {
    const fake = fakeHealth([health('fedcba9876543210fedcba9876543210fedcba98')]);
    expect(await waitForCommit(SHA, fake.options)).toBe(false);
    expect(fake.calls()).toBe(7); // 0 秒から 60 秒まで 10 秒ごと
  });
});
