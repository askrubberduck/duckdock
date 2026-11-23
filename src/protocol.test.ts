import { expect, test } from 'bun:test'

import {
  dirName,
  FACTORY_WHY,
  ghShorthand,
  hubJoins,
  hubLeaves,
  repoKey,
  whyText,
  type FactoryWhyCode,
} from './protocol.ts'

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

// A member takes a greater epoch, or its own hub's again (or, with none, any) in the same; an older one never. Its hub
// lets it go in its epoch or later; another hub only in a greater one.
test('hubJoins and hubLeaves: by epoch', () => {
  const at = { name: 'a', epoch: 2 }
  expect([
    hubJoins(at, { hub: 'a', epoch: 2 }),
    hubJoins(at, { hub: 'b', epoch: 3 }),
    hubJoins(at, { hub: 'b', epoch: 2 }),
    hubJoins(at, { hub: 'a', epoch: 1 }),
    hubJoins({ epoch: 2 }, { hub: 'b', epoch: 2 }),
    hubJoins(undefined, { hub: 'b', epoch: 0 }),
  ]).toEqual([true, true, false, false, true, true])
  expect([
    hubLeaves(at, { hub: 'a', epoch: 2 }),
    hubLeaves(at, { hub: 'b', epoch: 2 }),
    hubLeaves(at, { hub: 'b', epoch: 3 }),
  ]).toEqual([true, false, true])
})

// Only a network origin keys a repo layer (dockSettings.repos): a local path, file://, a remote helper's or a Windows
// drive names no repository every host shares.
test('repoKey: network origins key a repo, local ones none', () => {
  for (const [o, k] of [
    ['git@github.com:Me/x.git', 'github.com/me/x'],
    ['github.com:me/x', 'github.com/me/x'],
    ['https://github.com/me/x.git', 'github.com/me/x'],
    ['ssh://git@github.com:22/me/x', 'github.com/me/x'],
    ['git://gitlab.example/me/x', 'gitlab.example/me/x'],
  ])
    expect(repoKey(o!)).toBe(k!)
  for (const o of [
    '/srv/x',
    'file:///srv/x',
    '../x',
    'x',
    'C:\\src\\x',
    'c:/src/x',
    'ext::ssh -i k host x',
    'h:x',
    null,
  ])
    expect([o, repoKey(o)]).toEqual([o, null])
})

// A relative a/b is GitHub's; a URL, an scp form, a path or a dotted owner is not.
test('ghShorthand: owner/repo to its https URL, anything else null', () => {
  expect(ghShorthand('me/app')).toBe('https://github.com/me/app.git')
  expect(ghShorthand('my-org/a.b_c.git')).toBe('https://github.com/my-org/a.b_c.git')
  for (const s of [
    'git@github.com:me/app.git',
    'https://github.com/me/app',
    '/abs/a/b',
    '~/a/b',
    'a/b/c',
    '.x/y',
    'app',
  ])
    expect(ghShorthand(s)).toBeNull()
})

test('dirName: one folder name, no separator, not . or .., at most 100', () => {
  for (const s of ['app', 'my.app-2', '.config', 'a'.repeat(100)]) expect(dirName(s)).toBe(true)
  for (const s of ['', '.', '..', '../x', 'a/b', 'a b', 'a'.repeat(101)]) expect(dirName(s)).toBe(false)
})
