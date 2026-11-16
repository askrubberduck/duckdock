import { expect, test } from 'bun:test'

import { FACTORY_WHY, HUB_LEASE_MS, hubJoins, whyText, type FactoryWhyCode } from './protocol.ts'

// whyText says every code (FACTORY_WHY), each arg in its text: hostd's reason, log and status read it.
test('whyText is total over FACTORY_WHY and drops no arg', () => {
  const unsaid: Partial<Record<FactoryWhyCode, string[]>> = { R2: ['key'], pr: ['n'] } // for the board: R2's first key, a PR's number (its URL's)
  for (const code of Object.keys(FACTORY_WHY) as FactoryWhyCode[]) {
    const args = Object.fromEntries(FACTORY_WHY[code].map((a: string) => [a, `<${a}>`]))
    const text = whyText({ code, args })
    expect([code, text.length > 0, /undefined|\[object/.test(text)]).toEqual([code, true, false])
    for (const a of FACTORY_WHY[code] as readonly string[])
      if (!unsaid[code]?.includes(a)) expect([code, a, text.includes(`<${a}>`)]).toEqual([code, a, true])
  }
})

test('whyText of a code no FACTORY_WHY has (stored by another build): its text, else its JSON', () => {
  const stray = (args: Record<string, string>) => ({ code: 'gone' as never, args })
  expect(whyText(stray({ text: 'old words' }))).toBe('old words')
  expect(whyText(stray({ sha: 'x' }))).toBe('{"code":"gone","args":{"sha":"x"}}')
})

// A member's hub by its lease, on the member's clock: its own hub always, another live one only by hub.set's take,
// any hub once the lease ran out (the hub dropped it off line, or died).
test('hubJoins: the own hub, a take, or a lease run out', () => {
  const NOW = 10 * HUB_LEASE_MS,
    on = { hub: 'a' },
    live = NOW - 1000,
    out = NOW - HUB_LEASE_MS - 1
  expect([
    hubJoins(on, live, { hub: 'a' }, NOW),
    hubJoins(on, live, { hub: 'b' }, NOW),
    hubJoins(on, live, { hub: 'b', take: true }, NOW),
    hubJoins(on, out, { hub: 'b' }, NOW),
    hubJoins({}, undefined, { hub: 'b' }, NOW),
  ]).toEqual([true, false, true, true, true])
})
