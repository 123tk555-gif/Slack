/**
 * Render の入れ替わりを待つ。/health が返す版（commit）が、出したいコミットと同じになるまで聞き続ける。
 * 無料プランのサーバーは寝ていることがあり、起きるのに 1 分ほど、作り直しに数分かかる。
 */
export interface WaitOptions {
  /** 待つ上限（ミリ秒） */
  timeoutMs: number;
  /** 聞き直す間隔（ミリ秒） */
  intervalMs: number;
  /** /health の中身を返す。届かなければ例外 */
  fetchHealth: () => Promise<{ status: number; body: string }>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
}

/** /health の中身から版を取り出す。読めなければ null */
export function deployedCommit(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { commit?: unknown };
    return typeof parsed.commit === 'string' && parsed.commit ? parsed.commit : null;
  } catch {
    return null;
  }
}

/** 短い形（7 文字など）でも、長い形の頭と同じなら同じコミットとみなす */
export function sameCommit(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return Math.min(x.length, y.length) >= 7 && (x.startsWith(y) || y.startsWith(x));
}

/** 入れ替わったら true、上限まで待っても入れ替わらなければ false */
export async function waitForCommit(commit: string, options: WaitOptions): Promise<boolean> {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const deadline = now() + options.timeoutMs;
  for (;;) {
    let seen: string;
    try {
      const res = await options.fetchHealth();
      const current = res.status === 200 ? deployedCommit(res.body) : null;
      if (current && sameCommit(current, commit)) return true;
      seen = current ? `版 ${current.slice(0, 7)}` : `状態 ${res.status}`;
    } catch (error) {
      seen = `届かない（${(error as Error).message}）`;
    }
    if (now() >= deadline) return false;
    log(`まだ入れ替わっていない: ${seen}`);
    await sleep(options.intervalMs);
  }
}
