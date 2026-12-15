export async function smallestTrue(lo: number, hi: number, pred: (n: number) => Promise<boolean>): Promise<number | undefined> {
  if (lo > hi || !await pred(hi)) return undefined;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (await pred(mid)) hi = mid; else lo = mid + 1;
  }
  return lo;
}

export async function findHead(probe: (n: number) => Promise<boolean>): Promise<number | undefined> {
  const max = 2 ** 40;
  let seed: number | undefined;
  for (let n = 1; n <= max; n *= 2) if (await probe(n)) { seed = n; break; }
  if (seed === undefined) {
    for (let n = 1; n <= max; n = Math.max(n + 1, Math.floor(n * 1.1))) if (await probe(n)) { seed = n; break; }
  }
  if (seed === undefined) return undefined;
  if (seed === max) return max;
  let upper = Math.min(max, seed * 2);
  while (await probe(upper)) {
    if (upper === max) return max;
    upper = Math.min(max, upper * 2);
  }
  let lo = seed, hi = upper - 1;
  while (lo < hi) {
    const mid = lo + Math.ceil((hi - lo) / 2);
    if (await probe(mid)) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export class ReadBudgetExceeded extends Error {}
export class ReadBudget {
  private count = 0;
  use(): void { if (this.count >= 400) throw new ReadBudgetExceeded(); this.count++; }
}
