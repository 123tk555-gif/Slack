/**
 * IP ごとの回数の制限（トークンバケット）。全部 AWS の形では API Gateway の受付の上限がしていることの代わり。
 * 1 台のサーバーの中だけで数える（Render の無料プランは 1 台なので足りる）
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    /** 1 秒あたりに戻る回数 */
    private readonly perSecond = 10,
    /** 一度に使える回数の上限 */
    private readonly burst = 40,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** 1 回使う。使えなければ false */
  take(key: string): boolean {
    const t = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.burst, at: t };
    bucket.tokens = Math.min(this.burst, bucket.tokens + ((t - bucket.at) / 1000) * this.perSecond);
    bucket.at = t;
    const ok = bucket.tokens >= 1;
    if (ok) bucket.tokens -= 1;
    this.buckets.set(key, bucket);
    if (this.buckets.size > 10_000) this.sweep(t);
    return ok;
  }

  /** 満タンに戻った IP の記録を捨てて、メモリを使いすぎないようにする */
  private sweep(t: number) {
    for (const [key, bucket] of this.buckets) {
      const tokens = bucket.tokens + ((t - bucket.at) / 1000) * this.perSecond;
      if (tokens >= this.burst) this.buckets.delete(key);
    }
  }
}
