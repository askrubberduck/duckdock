import { expect, test } from 'bun:test'

import { approvalKey, imeKey, isMod, keyChar, keyOf, letter } from './keys.ts'
import { menuPicks } from './ui/menu.tsx'

const k = (key: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; code: string }> = {}) => ({
  key,
  code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...m,
})

test('y/n/s/a answer an approval only outside text fields and unmodified; ⇧N only with a named scope', () => {
  expect(approvalKey(k('y'), false, false)).toBe('allow')
  expect(approvalKey(k('n'), false, false)).toBe('deny')
  expect(approvalKey(k('s'), false, false)).toBe('stop') // deny and stop
  expect(approvalKey(k('s'), true, false)).toBeNull()
  expect(approvalKey(k('a'), false, true)).toBe('askAlways')
  expect(approvalKey(k('a'), false, false)).toBe('askAlways') // its one Always: a rule where the agent names no scope
  for (const key of ['y', 'n', 'a']) expect(approvalKey(k(key), true, true)).toBeNull() // composer or any field
  expect(approvalKey(k('y', { ctrlKey: true }), false, true)).toBeNull()
  expect(approvalKey(k('y', { metaKey: true }), false, true)).toBeNull()
  expect(approvalKey(k('x'), false, true)).toBeNull()
  // ⇧N: never, only with a named scope (else nothing: not a plain deny)
  expect(approvalKey({ ...k('N', { code: 'KeyN' }), shiftKey: true }, false, true)).toBe('never')
  expect(approvalKey({ ...k('N', { code: 'KeyN' }), shiftKey: true }, false, false)).toBeNull()
})

test("a bare letter is its key's position: y/n/a answer on a Russian layout too", () => {
  expect(approvalKey(k('н', { code: 'KeyY' }), false, false)).toBe('allow')
  expect(approvalKey(k('т', { code: 'KeyN' }), false, false)).toBe('deny')
  expect(approvalKey(k('ф', { code: 'KeyA' }), false, true)).toBe('askAlways')
  expect(letter({ key: 'р', code: 'KeyH' })).toBe('h')
  expect(letter({ key: '1', code: 'Digit1' })).toBeUndefined()
})

test("a Latin layout's letter is what it types (Dvorak, AZERTY), not its US position; digits by position", () => {
  expect(approvalKey(k('y', { code: 'KeyT' }), false, false)).toBe('allow') // Dvorak y
  expect(approvalKey(k('f', { code: 'KeyY' }), false, false)).toBeNull() // Dvorak f on the US y
  expect(approvalKey(k('a', { code: 'KeyQ' }), false, true)).toBe('askAlways') // AZERTY a
  expect(approvalKey(k('q', { code: 'KeyA' }), false, true)).toBeNull() // AZERTY q on the US a
  const sh = (key: string, code: string, shiftKey = false) => keyOf({ key, code, shiftKey })
  expect(sh('k', 'KeyV')).toBe('k') // Dvorak ⌘K
  expect(sh('л', 'KeyK')).toBe('k') // Russian ⌘K
  expect(sh('A', 'KeyQ', true)).toBe('A') // AZERTY ⌘⇧A
  expect(sh('&', 'Digit1')).toBe('1') // AZERTY ⌘1
  expect(sh(',', 'KeyM')).toBe(',') // AZERTY ⌘,
  expect(sh('б', 'Comma')).toBe(',') // Russian ⌘,
  expect(sh('?', 'Slash', true)).toBe('?')
  expect(sh('S', 'KeyS')).toBe('s') // Caps Lock: still ⌘S, not ⌘⇧S
  expect(keyChar({ key: 'F', code: 'KeyF' })).toBe('f')
  expect(sh('Backspace', 'Backspace')).toBe('Backspace')
})

test('on a Mac only ⌘ is the shortcut modifier; elsewhere Ctrl outside a terminal', () => {
  expect(isMod(k('k', { ctrlKey: true }), true, false)).toBe(false) // emacs ctrl+k stays in the text
  expect(isMod(k('k', { metaKey: true }), true, true)).toBe(true)
  expect(isMod(k('k', { ctrlKey: true }), false, false)).toBe(true)
  expect(isMod(k('k', { ctrlKey: true }), false, true)).toBe(false)
})

test("a key is the IME's while composing, or with WebKit's keyCode 229 after composition ends", () => {
  expect(imeKey({ isComposing: true, keyCode: 27 })).toBe(true)
  expect(imeKey({ isComposing: false, keyCode: 229 })).toBe(true)
  expect(imeKey({ isComposing: false, keyCode: 27 })).toBe(false)
})

// The Always menu that a opens on its first item (deny-and-stop.html): Enter picks it; a held key's repeat, or a stray
// Space before an arrow moved the highlight, picks nothing (a grant for the whole agent session).
test('a menu opened on its first item: Enter picks, a repeat or a stray Space does not', () => {
  const down = (key: string, repeat = false) => ({ key, repeat })
  expect(menuPicks(down('Enter'), 0, false)).toBe(true)
  expect(menuPicks(down('Enter', true), 0, false)).toBe(false)
  expect(menuPicks(down(' '), 0, false)).toBe(false)
  expect(menuPicks(down(' '), 0, true)).toBe(true)
  expect(menuPicks(down('Enter'), -1, true)).toBe(false) // nothing highlighted: a pointer-opened menu
})
