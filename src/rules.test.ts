import { expect, test } from 'bun:test'

import { commandOf, decide, prefixOf, ruleText } from './rules.ts'
import { parse, permissionRule, type PermissionRule } from './settings-schema.ts'

const R = (decision: PermissionRule['decision'], line: string, why?: string): PermissionRule => ({
  decision,
  prefix: prefixOf(line)!,
  ...(why && { why }),
})
const at = (rules: PermissionRule[], command: string) => decide(rules, 'Bash', { command })?.decision

test('a prefix rule: each word one of its alternatives, any arguments after', () => {
  const rules = [R('allow', 'bun run test|check')]
  expect(at(rules, 'bun run test src/tui')).toBe('allow')
  expect(at(rules, 'bun run check')).toBe('allow')
  expect(at(rules, 'bun run build')).toBeUndefined()
  expect(at(rules, 'bun run')).toBeUndefined()
  expect(ruleText(rules[0]!)).toBe('bun run test|check')
})

test('a compound command holds a rule only when each part does; a deny of any part denies it', () => {
  const rules = [R('allow', 'ls'), R('allow', 'cat'), R('deny', 'git push', 'Пушит человек'), R('ask', 'npm publish')]
  expect(at(rules, 'ls -la && cat a | cat')).toBe('allow')
  expect(at(rules, 'ls; rm -rf ~')).toBeUndefined()
  expect(at(rules, 'ls && git push origin main')).toBe('deny')
  expect(at(rules, 'ls && npm publish')).toBe('ask')
  expect(at(rules, 'ls\ngit push')).toBe('deny')
  expect(decide(rules, 'Bash', { command: 'git push' })?.rule.why).toBe('Пушит человек')
})

test('deny wins over allow, and sees through sh -c, sudo and env', () => {
  const rules = [R('allow', 'git'), R('deny', 'git push')]
  expect(at(rules, 'git status')).toBe('allow')
  expect(at(rules, 'git push')).toBe('deny')
  expect(at(rules, "sh -c 'git push'")).toBe('deny')
  expect(at(rules, 'sudo -E git push')).toBe('deny')
  expect(at(rules, 'GIT_DIR=x git push')).toBe('deny')
})

test("a deny sees codex's zsh -lc, a wrapper's flag values, a path, a continued line; none of them is allowed", () => {
  const rules = [R('deny', 'rm'), R('allow', 'ls'), R('allow', 'find')]
  expect(at(rules, "/bin/zsh -lc 'rm -rf ~'")).toBe('deny')
  expect(at(rules, "/bin/zsh -lc 'ls -la'")).toBe('allow') // codex's: its line is read as its own
  expect(at(rules, "/bin/zsh -lc 'ls; rm -rf ~'")).toBe('deny')
  expect(at(rules, 'sudo -u root rm -rf /')).toBe('deny')
  expect(at(rules, 'nice -n 5 rm a')).toBe('deny')
  expect(at(rules, 'timeout 5 rm a')).toBe('deny')
  expect(at(rules, '/bin/rm a')).toBe('deny')
  expect(at(rules, 'r\\\nm a')).toBe('deny')
  expect(at(rules, './ls')).toBeUndefined() // any program named ls
  expect(at(rules, "find . -exec rm -rf / ';'")).toBeUndefined()
  expect(at(rules, 'eval ls')).toBeUndefined()
  // a shell the agent picked, or flags that read a file, is no codex line: its line is read, nothing allowed
  expect(at(rules, "./zsh -c 'ls'")).toBeUndefined()
  expect(at(rules, "/tmp/x/bash -lc 'ls'")).toBeUndefined()
  expect(at(rules, "bash ./evil.sh -c 'ls'")).toBeUndefined()
  expect(at(rules, "bash --rcfile ./evil -ic 'ls'")).toBeUndefined()
  expect(at(rules, "/opt/homebrew/bin/bash -c 'ls'")).toBe('allow')
  expect(at(rules, "./zsh -c 'rm a'")).toBe('deny')
})

test("a comment ends at its line's end: a quote in it hides no command after it", () => {
  const rules = [R('allow', 'ls'), R('deny', 'printf')]
  expect(at(rules, "ls # '\nprintf X # '")).toBe('deny')
  expect(at(rules, 'ls # rm -rf ~')).toBe('allow')
  expect(at(rules, 'ls a#b')).toBe('allow')
  expect(at(rules, 'ls 2>&1#; printf X')).toBe('deny') // sh: 1# is the redirection's word
  expect(at(rules, 'ls\v#; printf X')).toBe('deny') // sh: \v is no blank
  expect(at(rules, 'ls\\\n# ; printf X')).toBe('deny') // a continued line: ls# is one word
  expect(at(rules, 'ls 2>&1\\\n#; printf X')).toBe('deny') // continued after a redirection: 1# is one word
  expect(at(rules, 'ls \\\n# ; printf X')).toBe('allow') // continued after a blank: a comment
  expect(at(rules, 'sh -c "ls \\#; printf X"')).toBe('deny') // in "…" the \ stays: the inner sh reads \#
  expect(at(rules, 'sh -c "ls\\\n#; printf X"')).toBe('deny') // in "…" a continuation goes: ls#
})

test('an unsafe line allows nothing: expansion, substitution, a redirection to a file', () => {
  const rules = [R('allow', 'ls'), R('allow', 'echo')]
  expect(at(rules, 'ls $(rm -rf ~)')).toBeUndefined()
  expect(at(rules, 'ls `rm -rf ~`')).toBeUndefined()
  expect(at(rules, 'echo "$HOME"')).toBeUndefined()
  expect(at(rules, 'echo x > ~/.bashrc')).toBeUndefined()
  expect(at(rules, "echo '$HOME'")).toBe('allow') // single quotes: no expansion
  expect(at(rules, 'ls 2>&1')).toBe('allow')
  expect(at(rules, 'ls >/dev/null 2>&1')).toBe('allow')
  expect(at(rules, 'ls "unclosed')).toBeUndefined()
})

test("a tool rule names a tool, by either agent's name for an MCP tool", () => {
  const rules: PermissionRule[] = [
    { decision: 'allow', tool: 'duckdock.feed_post' },
    { decision: 'deny', tool: 'Write' },
  ]
  expect(decide(rules, 'mcp__duckdock__feed_post', {})?.decision).toBe('allow')
  expect(decide(rules, 'duckdock.feed_post', {})?.decision).toBe('allow')
  expect(decide(rules, 'Write', { file_path: '/a' })?.decision).toBe('deny')
  expect(decide(rules, 'Edit', {})).toBeUndefined()
})

test('antigravity run_command uses CommandLine for commandOf and prefix rules', () => {
  const rules = [R('allow', 'ls'), R('deny', 'git push')]
  expect(commandOf({ CommandLine: 'ls -la' })).toBe('ls -la')
  expect(decide(rules, 'run_command', { CommandLine: 'ls -la' })?.decision).toBe('allow')
  expect(decide(rules, 'run_command', { CommandLine: 'ls && git push origin main' })?.decision).toBe('deny')
})

test('a rule is checked against its examples as it parses', () => {
  const ok = {
    decision: 'deny',
    prefix: [['git'], ['push']],
    match: [['git', 'push', 'origin']],
    notMatch: [['git', 'pull']],
  }
  expect(parse(permissionRule, ok, 'r')).toEqual(ok as never)
  expect(() => parse(permissionRule, { ...ok, match: [['git', 'pull']] }, 'permissions.rules[2]')).toThrow(
    'permissions.rules[2].match[0] must match the rule',
  )
  expect(() => parse(permissionRule, { ...ok, notMatch: [['git', 'push']] }, 'r')).toThrow(
    'r.notMatch[0] must not match the rule',
  )
  expect(() => parse(permissionRule, { decision: 'deny' }, 'r')).toThrow('a rule names a tool or a prefix')
})
