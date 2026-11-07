// The Wilson score interval of k successes in n trials (z 1.96: 95%), honest on small samples where k/n is not.
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 1];
  const p = k / n,
    d = 1 + (z * z) / n,
    mid = p + (z * z) / (2 * n),
    half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (mid - half) / d), Math.min(1, (mid + half) / d)];
}
