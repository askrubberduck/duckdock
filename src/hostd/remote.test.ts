import { expect, test } from 'bun:test'

import { keychainService } from './remote.ts'

// Claude Code's keychain item (2.1.330, its m8): the plain name for its default home; for a CLAUDE_CONFIG_DIR set, the
// first 8 hex of sha256 over the dir as given, NFC (shasum -a 256 of "/Users/x/.claude-work": 74ed04d5…);
// CLAUDE_SECURESTORAGE_CONFIG_DIR, when defined, decides instead: empty, plain; else its own hash.
test('keychainService: plain for the default home, suffixed by a CLAUDE_CONFIG_DIR, SECURESTORAGE first', () => {
  const work = '/Users/x/.claude-work'
  expect(keychainService({}, '/Users/x/.claude')).toBe('Claude Code-credentials')
  expect(keychainService({ CLAUDE_CONFIG_DIR: work }, work)).toBe('Claude Code-credentials-74ed04d5')
  // the same dir in NFD and NFC ("café", e and U+0301 against U+00E9): one item
  const nfd = '/Users/x/café',
    nfc = '/Users/x/café'
  expect(nfd).not.toBe(nfc)
  expect(keychainService({ CLAUDE_CONFIG_DIR: nfd }, nfd)).toBe(keychainService({ CLAUDE_CONFIG_DIR: nfc }, nfc))
  expect(keychainService({ CLAUDE_CONFIG_DIR: work, CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }, work)).toBe(
    'Claude Code-credentials',
  )
  expect(keychainService({ CLAUDE_SECURESTORAGE_CONFIG_DIR: work }, '/Users/x/.claude')).toBe(
    'Claude Code-credentials-74ed04d5',
  )
})
