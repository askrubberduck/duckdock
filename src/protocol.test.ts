import { expect, test } from 'bun:test'

import { FACTORY_WHY, hubJoins, whyText, type FactoryWhyCode } from './protocol.ts'

// whyText says every code (FACTORY_WHY), each arg in its text: hostd's reason, log and status read it.
test('whyText is total over FACTORY_WHY and drops no arg', () => {
  const unsaid: Partial<Record<FactoryWhyCode, string[]>> = {
    R2: ['key'],
    pr: ['n'],
    landedOutside: ['n'],
  } // for the board: R2's first key, a PR's number (its URL's); landedOutside's reason is its SHA alone (the held check)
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

// One hub a member at a time: its own, or any while it has none; only its hub lets it go (hub.leave).
test('hubJoins: a member joins its own hub or, with none, any; another hub never', () => {
  expect([
    hubJoins({ hub: 'a' }, { hub: 'a' }),
    hubJoins({}, { hub: 'b' }),
    hubJoins({ hub: 'a' }, { hub: 'b' }),
  ]).toEqual([true, true, false])
})
