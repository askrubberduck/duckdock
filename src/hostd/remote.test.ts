import { expect, test } from 'bun:test'

import { keychainService } from './remote.ts'

// Claude Code's keychain item (2.1.330): the plain name for its default home; for a CLAUDE_CONFIG_DIR set, the first 8
// hex of sha256 over the dir as given (shasum -a 256 of "/Users/x/.claude-work": 74ed04d5…), NFC first.
test('keychainService: plain for the default home, suffixed by the hash of a CLAUDE_CONFIG_DIR set', () => {
  expect(keychainService()).toBe('Claude Code-credentials')
  expect(keychainService('/Users/x/.claude-work')).toBe('Claude Code-credentials-74ed04d5')
  expect(keychainService('/Users/x/café')).toBe(keychainService('/Users/x/café'))
})
