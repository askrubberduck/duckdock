import { expect, test } from 'bun:test'

import { parse, permissionRule, type PermissionRule } from '../schema/settings.ts'
import { decide, lineOf, prefixOf, ruleText } from './rules.ts'

const R = (decision: PermissionRule['decision'], line: string, why?: string): PermissionRule => ({
  decision,
  prefix: prefixOf(line)!,
  ...(why && { why }),
})
const at = (rules: PermissionRule[], command: string) => decide(rules, 'Bash', { command })?.decision
const each = (rules: PermissionRule[], want: PermissionRule['decision'] | undefined, lines: string[]) =>
  expect(lines.map((x) => [x, at(rules, x)])).toEqual(lines.map((x) => [x, want]))

test('a prefix rule: each word one of its alternatives, any arguments after', () => {
  const rules = [R('allow', 'bun run test|check')]
  each(rules, 'allow', ['bun run test src/tui', 'bun run check'])
  each(rules, undefined, ['bun run build', 'bun run'])
  expect(ruleText(rules[0]!)).toBe('bun run test|check')
})

test('a compound command holds a rule only when each part does; a deny of any part denies it', () => {
  const rules = [R('allow', 'ls'), R('allow', 'cat'), R('deny', 'git push', 'Пушит человек'), R('ask', 'npm publish')]
  expect(at(rules, 'ls -la && cat a | cat')).toBe('allow')
  expect(at(rules, 'ls; rm -rf ~')).toBeUndefined()
  expect(at(rules, 'ls && npm publish')).toBe('ask')
  expect(at(rules, 'ls\ngit push')).toBe('deny')
  expect(decide(rules, 'Bash', { command: 'git push' })?.rule.why).toBe('Пушит человек')
})

test('deny wins over allow, and sees through sh -c, sudo and env', () => {
  const rules = [R('allow', 'git'), R('deny', 'git push')]
  each(rules, 'deny', [
    ...['git push', "sh -c 'git push'", 'sudo -E git push', 'GIT_DIR=x git push'],
    ...['git -C /repo push', 'git -c a=b push', 'git --no-pager push', 'git --git-dir=x --work-tree y push'],
    ...['(git push)', 'echo $(git push)', 'echo `git push`', '{ git push; }', '! git push', 'f() { git push; }'],
    ...['echo `x`#; git push', 'echo $(x)#; git push'], // no comment: the # goes on with the word
    ...['if git push; then ls; fi', 'if ls; then git push; fi', 'for x in a; do git push; done'],
    ...['while ! git push; do ls; done', 'case x in x) git push;; esac', 'function f { git push; }'],
    ...['bash -euo pipefail -c "git push"', 'bash --login -c "git push"', 'bash +x -c "git push"'],
    ...['bash --rcfile x -ic "git push"', 'bash -c -e "git push"', 'bash -O extglob -c -- "git push"'],
    ...['zsh -oerrexit -c "git push"', "cat <<'EOF'\n`x`\nEOF\n(git push)", 'a=(x $(git push))'],
    ...["cat <<<'x'\n(git push)", 'find . -exec git -C x push {} ;'],
    "find . -name x -execdir sh -c 'git push' \\; -print",
  ])
  // not a push: the words stand in a text, or after the subcommand
  each(rules, 'allow', [
    ...['git status', 'git commit -m push', 'git commit -m "(git push)"', 'git -C push status', 'git log -- push'],
  ])
  const text = "cat <<'EOF'\nDo not `git push` (git push).\nEOF"
  each(rules, undefined, ['echo "(git push)"', text, 'a=(git push)', 'constructor -x'])
  each([R('deny', 'bash')], 'deny', ['bash --login -c ls', 'bash -euo pipefail -c ls'])
  expect(lineOf(`find ${'-exec '.repeat(500)}x`).parts.length).toBeLessThan(3)
  // none of these forms is allowed
  const git = [R('allow', 'git'), R('allow', 'ls')]
  each(git, undefined, ['(git log)', '{ git log; }', '! ls', 'bash --login -c ls', 'bash -eo x -c ls', 'bash -c -e ls'])
  expect(at([R('allow', 'git log')], 'git -c core.pager=x log')).toBeUndefined()
})

test("a deny sees codex's zsh -lc, a wrapper's flag values, a path, a continued line; none of them is allowed", () => {
  const rules = [R('deny', 'rm'), R('allow', 'ls'), R('allow', 'find')]
  each(rules, 'deny', [
    ...["/bin/zsh -lc 'rm -rf ~'", "/bin/zsh -lc 'ls; rm -rf ~'", 'sudo -u root rm -rf /', 'nice -n 5 rm a'],
    ...['timeout 5 rm a', '/bin/rm a', 'r\\\nm a', "./zsh -c 'rm a'", "find . -exec rm -rf / ';'"],
  ])
  // codex's: its line is read as its own
  expect(at(rules, "/bin/zsh -lc 'ls -la' && /opt/homebrew/bin/bash -c 'ls'")).toBe('allow')
  // ./ls: any program named ls. A shell the agent picked, or flags that read a file, is no codex line
  each(rules, undefined, [
    ...['./ls', "find . -exec ls ';'", 'eval ls', "./zsh -c 'ls'", "/tmp/x/bash -lc 'ls'", "bash ./x.sh -c 'ls'"],
  ])
})

test("a comment ends at its line's end: a quote in it hides no command after it", () => {
  const rules = [R('allow', 'ls'), R('deny', 'printf')]
  expect(at(rules, "ls # '\nprintf X # '")).toBe('deny')
  expect(at(rules, 'ls 2>&1#; printf X')).toBe('deny') // sh: 1# is the redirection's word
  expect(at(rules, 'ls\v#; printf X')).toBe('deny') // sh: \v is no blank
  expect(at(rules, 'ls\\\n# ; printf X')).toBe('deny') // a continued line: ls# is one word
  expect(at(rules, 'ls 2>&1\\\n#; printf X')).toBe('deny') // continued after a redirection: 1# is one word
  each(rules, 'allow', ['ls # rm -rf ~', 'ls a#b', 'ls \\\n# ; printf X']) // the last: continued after a blank, a comment
  expect(at(rules, 'sh -c "ls \\#; printf X"')).toBe('deny') // in "…" the \ stays: the inner sh reads \#
  expect(at(rules, 'sh -c "ls\\\n#; printf X"')).toBe('deny') // in "…" a continuation goes: ls#
})

test('an unsafe line allows nothing: expansion, substitution, a redirection to a file', () => {
  const rules = [R('allow', 'ls'), R('allow', 'echo')]
  each(rules, undefined, ['ls $(rm -rf ~)', 'ls `rm -rf ~`', 'echo "$HOME"', 'echo x > ~/.bashrc', 'ls "unclosed'])
  each(rules, 'allow', ["echo '$HOME'", 'ls 2>&1', 'ls >/dev/null 2>&1'])
})

test("a tool rule names a tool, by either agent's name for an MCP tool", () => {
  const rules: PermissionRule[] = [
    { decision: 'allow', tool: 'duckdock.feed_post' },
    { decision: 'deny', tool: 'Write' },
  ]
  for (const tool of ['mcp__duckdock__feed_post', 'duckdock.feed_post'])
    expect(decide(rules, tool, {})?.decision).toBe('allow')
  expect(decide(rules, 'Write', { file_path: '/a' })?.decision).toBe('deny')
  expect(decide(rules, 'Edit', {})).toBeUndefined()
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
