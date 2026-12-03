import { expect, test } from 'bun:test'

import { alwaysWords, firstCut, rootBlocked, rootPatch } from './rules-edit.ts'

test('"Always…" first cuts where the agent proposed, only when the command starts with that prefix', () => {
  const w = alwaysWords('Bash', { command: "/bin/zsh -lc 'git push origin main'" })
  expect(firstCut(w, ['git', 'push'])).toBe(2)
  expect(firstCut(w, ['git', 'pull'])).toBe(4) // another command's prefix: every word
  expect(firstCut(w, undefined)).toBe(4)
  expect(firstCut(alwaysWords('Write', { file_path: '/a' }), ['Write'])).toBe(1)
})

// The bug: the warning stays after either fix, or auto leaves the factory's bypass agents to die as root.
test('a root host blocks claude until IS_SANDBOX=1, which both fixes write; auto also asks; codex never', () => {
  expect(rootBlocked({})).toEqual(['claude'])
  expect(rootBlocked({ agents: { claude: { defaultPermission: 'auto' } } })).toEqual(['claude'])
  expect(rootPatch('claude', 'auto')).toEqual({ env: { IS_SANDBOX: '1' }, defaultPermission: 'auto' })
  expect(rootBlocked({ agents: { claude: rootPatch('claude', 'auto') } })).toEqual([])
  expect(rootBlocked({ agents: { claude: rootPatch('claude', 'bypass') } })).toEqual([])
  expect(rootBlocked({ env: { IS_SANDBOX: '1' } })).toEqual([])
  expect(rootBlocked({}, { IS_SANDBOX: '1' })).toEqual([]) // every host's
  expect(rootBlocked({ env: { IS_SANDBOX: '0' } }, { IS_SANDBOX: '1' })).toEqual(['claude'])
  expect(rootBlocked({ agents: { claude: { off: true } } })).toEqual([])
})
