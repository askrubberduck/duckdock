import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import { alwaysDraft, alwaysWords, draftOf, examples, permSummary, rulePatch, ruleOf, savable } from './rules-edit.ts'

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
