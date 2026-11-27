import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import {
  alwaysDraft,
  alwaysWords,
  draftOf,
  examples,
  firstCut,
  permSummary,
  rootBlocked,
  rootPatch,
  rulePatch,
  ruleOf,
  savable,
} from './rules-edit.ts'

test('"Always…" takes the request\'s first command, cut to the words kept; a tool without a command: its name', () => {
  const w = alwaysWords('Bash', { command: 'bun run test src/tui && echo ok' })
  expect(w).toEqual({ kind: 'command', words: ['bun', 'run', 'test', 'src/tui'], parts: 2 })
  expect(alwaysWords('Bash', { command: "/bin/zsh -lc 'sudo -u x npm test'" }).words).toEqual(['npm', 'test']) // as rules read it
  expect(ruleOf(alwaysDraft(w, 3, 'allow'))).toEqual({ decision: 'allow', prefix: [['bun'], ['run'], ['test']] })
  expect(ruleOf(alwaysDraft(alwaysWords('Bash', { command: "echo 'a b'" }), 2, 'deny'))).toEqual({
    decision: 'deny',
    prefix: [['echo'], ['a b']],
  })
  expect(ruleOf(alwaysDraft(alwaysWords('Write', { file_path: '/a' }), 1, 'ask'))).toEqual({
    decision: 'ask',
    tool: 'Write',
  })
})

test('"Always…" first cuts where the agent proposed, only when the command starts with that prefix', () => {
  const w = alwaysWords('Bash', { command: "/bin/zsh -lc 'git push origin main'" })
  expect(firstCut(w, ['git', 'push'])).toBe(2)
  expect(firstCut(w, ['git', 'pull'])).toBe(4) // another command's prefix: every word
  expect(firstCut(w, undefined)).toBe(4)
  expect(firstCut(alwaysWords('Write', { file_path: '/a' }), ['Write'])).toBe(1)
})

test("a draft's examples are checked as typed; save waits for every one; a rule's round trip keeps them", () => {
  const d = {
    decision: 'deny',
    kind: 'command',
    line: 'git push',
    why: '',
    match: ['git push origin'],
    notMatch: ['git pull', 'git push -f'],
  } as const
  const e = examples({ ...d, match: [...d.match], notMatch: [...d.notMatch] })
  expect(e.match.map((x) => x.ok)).toEqual([true])
  expect(e.notMatch.map((x) => x.ok)).toEqual([true, false])
  expect(savable({ ...d, match: [...d.match], notMatch: ['git pull'] })).toBe(true)
  const r = ruleOf({ ...d, match: [...d.match], notMatch: ['git pull'] })!
  expect(ruleOf(draftOf(r))).toEqual(r)
  expect(rulePatch('k', null)).toEqual({ permissions: { rules: { k: null } } }) // one rule a write
})

test("a host's permissions in one line: its rules' count, its reviewer, codex's server", () => {
  setLang('ru')
  try {
    const deny = { decision: 'deny' as const, prefix: [['git'], ['push']] }
    expect(
      permSummary({
        rules: { a: deny, b: deny, c: deny, d: deny },
        review: { agent: 'claude', model: 'sonnet' },
        codexServer: true,
      }),
    ).toBe('4 правила · ревьюер: claude sonnet · codex: один сервер')
    expect(permSummary({ rules: {}, review: false })).toBe('нет правил · ревьюер не выбран · codex: процесс на чат')
  } finally {
    setLang('en')
  }
})

// The bug: the warning stays after either fix, or auto leaves the factory's bypass agents to die as root.
test('a root host blocks claude until IS_SANDBOX=1, which both fixes write; auto also asks; codex never', () => {
  expect(rootBlocked({})).toEqual(['claude'])
  expect(rootBlocked({ agents: { claude: { defaultPermission: 'auto' } } })).toEqual(['claude'])
  expect(rootPatch('claude', 'auto')).toEqual({ env: { IS_SANDBOX: '1' }, defaultPermission: 'auto' })
  expect(rootBlocked({ agents: { claude: rootPatch('claude', 'auto') } })).toEqual([])
  expect(rootBlocked({ agents: { claude: rootPatch('claude', 'bypass') } })).toEqual([])
  expect(rootBlocked({ env: { IS_SANDBOX: '1' } })).toEqual([])
  expect(rootBlocked({ agents: { claude: { off: true } } })).toEqual([])
})
