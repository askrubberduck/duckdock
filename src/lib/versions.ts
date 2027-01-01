// Versions compare by their first dotted number ("gh version 2.103.2 (2026-…)" is 2.103.2); either without one: no.
// Whether version v runs what needs min: a prerelease of min comes before it.
export const reaches = (v: string, min: string) =>
  newer(v, min) || (!!nums(v) && !!nums(min) && !newer(min, v) && !/\d+(?:\.\d+)+-/.test(v))
// A version's first dotted number, as a version line names it.
export const versionNumber = (v?: string | null) => /\d+(?:\.\d+)+/.exec(v ?? '')?.[0]
const nums = (v?: string | null) => versionNumber(v)?.split('.').map(Number)
export function newer(latest: string, installed?: string | null) {
  const a = nums(latest),
    b = nums(installed)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}
