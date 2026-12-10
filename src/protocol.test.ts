import { expect, test } from 'bun:test'

import { asSessionId } from './ids.ts'
import {
  checksSum,
  dirName,
  FACTORY_WHY,
  forgeCan,
  type ForgeKind,
  ghShorthand,
  hubJoins,
  hubLeaves,
  knownForge,
  needsHuman,
  plainSecrets,
  prNumber,
  REFS_MAX,
  refsIn,
  repoKey,
  whyText,
  type FactoryWhyCode,
  type PrCheck,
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

// What names a repo or a folder: only a network origin keys a repo layer (dockSettings.repos), a relative a/b is
// GitHub's shorthand, a folder name is one path segment.
test('repoKey, ghShorthand and dirName over their accepted and refused inputs', () => {
  for (const [o, k] of [
    ['git@github.com:Me/x.git', 'github.com/me/x'],
    ['github.com:me/x', 'github.com/me/x'],
    ['https://github.com/me/x.git', 'github.com/me/x'],
    ['ssh://git@github.com:22/me/x', 'github.com/me/x'],
    ['git://gitlab.example/me/x', 'gitlab.example/me/x'],
    ...['/srv/x', 'file:///srv/x', '../x', 'x', 'C:\\src\\x', 'c:/src/x', 'ext::ssh -i k host x', 'h:x', null].map(
      (o) => [o, null],
    ),
  ] as const)
    expect([o, repoKey(o)]).toEqual([o, k])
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
  for (const s of ['app', 'my.app-2', '.config', 'a'.repeat(100)]) expect(dirName(s)).toBe(true)
  for (const s of ['', '.', '..', '../x', 'a/b', 'a b', 'a'.repeat(101)]) expect(dirName(s)).toBe(false)
})

// needsHuman (the chat's waiting mark, Session.owes, and the line's YOU): each case the human owes an answer, and the
// asks that are not the human's (a role's, the product's, an answered one), or anything of a busy item.
test('needsHuman over each thing an item can ask, and what it does not owe the human', () => {
  const asking = (o: object = {}) => ({ to: 'human', question: 'q', ts: 0, ...o })
  const i = (o: object) =>
    needsHuman({
      state: 'working',
      asking: null,
      dispute: null,
      ask: null,
      acceptor: 'human',
      report: false,
      watch: null,
      ...o,
    } as Parameters<typeof needsHuman>[0])
  const dispute = { criterion: 'c2', text: 't', why: 'w', ts: 0 }
  const cases: Record<string, [object, boolean]> = {
    'nothing asked': [{}, false],
    'a question to the human': [{ asking: asking() }, true],
    'an answered question': [{ asking: asking({ answered: true }) }, false],
    'a question to a role': [{ asking: asking({ to: 'architect' }) }, false],
    'a question the product answers': [{ asking: asking({ product: true }) }, false],
    'a dispute': [{ dispute }, true],
    'a dispute the product decides': [{ dispute: { ...dispute, product: true } }, false],
    "its chat's question": [{ ask: { id: 'q1', ts: 0, questions: [] } }, true],
    'a document for the human to accept': [{ state: 'delivered' }, true],
    'a document a role accepts': [{ state: 'delivered', acceptor: 'role:architect' }, false],
    "a role's report to see": [{ report: true }, true],
    'waiting for the human': [{ state: 'waiting-human' }, true],
    "the watch's ask": [{ watch: { at: 0 } }, true],
    'a busy item': [{ state: 'waiting-human', asking: asking(), busy: 'pr' }, false],
  }
  const of = (f: (c: [object, boolean]) => unknown) =>
    Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, f(c)]))
  expect(of(([o]) => i(o))).toEqual(of(([, want]) => want))
})

// The one rule of what a chat's message references (hostd snapshots it, the composers mark it, the sent message links
// it). Regression: the composers marked more tags than hostd read.
test('refsIn: chats and tickets first, files on the slots left, each occurrence where it stands', () => {
  const names = new Map([['mallard', asSessionId('s2')]])
  const read = (text: string) => refsIn(text, names).map((r) => `${r.kind}:${text.slice(r.from, r.to)}`)
  expect(read('@mallard, @zz, #dd-1 and @src/a.ts; @mallard.ts again @mallard')).toEqual([
    'chat:@mallard',
    'ticket:#dd-1',
    'file:@src/a.ts',
    'file:@mallard.ts', // a file, not the chat mallard
    'chat:@mallard',
  ])
  const keys = Array.from({ length: REFS_MAX + 1 }, (_, i) => `#K-${i}`).join(' ')
  expect(read(`@src/a.ts ${keys} #K-0`)).toEqual([
    ...Array.from({ length: REFS_MAX }, (_, i) => `ticket:#K-${i}`),
    'ticket:#K-0', // a repeat takes no slot
  ]) // the 21st key and the file past REFS_MAX stay text
})

// Catches: a verdict that says "failed" after a rerun the rows show running (the summary must agree with hostd's).
test("checksSum: pr.view's checks in one word, as hostd sums pr.list's", () => {
  const c = (...states: PrCheck['state'][]) => states.map((state, i) => ({ name: `c${i}`, state }))
  const cases = [
    [c(), null],
    [c('pass', 'skipped'), 'pass'],
    [c('skipped'), 'pass'],
    [c('pass', 'pending'), 'pending'],
    [c('pending', 'fail', 'pass'), 'fail'],
  ] as const
  for (const [cs, want] of cases)
    expect([cs.map((x) => x.state), checksSum(cs)]).toEqual([cs.map((x) => x.state), want])
})

test("forges: a host's forge, a PR URL's number on each, and the acts a forge's caps allow", () => {
  const hosts: [string, ForgeKind | null][] = [
    ['github.com', 'github'],
    ['GitLab.com', 'gitlab'],
    ['dev.azure.com', 'azure'],
    ['ssh.dev.azure.com', 'azure'],
    ['acme.visualstudio.com', 'azure'],
    ['sourcecraft.dev', 'sourcecraft'],
    ['bitbucket.org', 'bitbucket'],
    ['git.example.com', null], // the [forges] setting's, else GitHub's
  ]
  expect(hosts.map(([h]) => knownForge(h))).toEqual(hosts.map(([, k]) => k))
  const urls: [string, number | null][] = [
    ['https://github.com/me/demo/pull/48', 48],
    ['https://gitlab.com/me/demo/-/merge_requests/7', 7],
    ['https://dev.azure.com/org/proj/_git/demo/pullrequest/12', 12],
    ['https://sourcecraft.dev/me/demo/pulls/3', 3],
    ['https://bitbucket.org/me/demo/pull-requests/5', 5],
    ['https://github.com/me/demo/pull/48/files', 48], // a tab of the PR
    ['https://github.com/me/demo/pull/48#pullrequestreview-1', 48],
    ['https://gitlab.com/me/demo/-/merge_requests/7?tab=diffs', 7],
    ['https://github.com/me/demo/pull/48x', null],
    ['https://github.com/me/demo/issues/48', null],
  ]
  expect(urls.map(([u]) => prNumber(u))).toEqual(urls.map(([, n]) => n))
  const lab = { kind: 'gitlab' as const, caps: ['threads' as const, 'draft' as const], supported: true }
  const none = { kind: 'azure' as const, caps: [], supported: false } // no port: nothing goes
  expect(
    (['pr.reply', 'pr.resolve', 'pr.rerun', 'pr.checkLog', 'pr.updateBranch', 'pr.ready', 'pr.merge'] as const).map(
      (m) => [forgeCan(lab, m), forgeCan(undefined, m), forgeCan(none, m)],
    ),
  ).toEqual([
    [true, true, false],
    [false, true, false],
    [false, true, false],
    [false, true, false],
    [false, true, false],
    [true, true, false],
    [true, true, false],
  ])
})

// plainSecrets: the one rule that hostd's relay refuses an agent's server by and the app's MCP form warns the human by.
test('plainSecrets finds a literal under a secret-looking name, a URL password and a secret on the command line', () => {
  const cases: [Parameters<typeof plainSecrets>[0], ReturnType<typeof plainSecrets>][] = [
    [
      { command: 'npx srv', env: { GH_TOKEN: 'ghp_x', MODE: 'fast' } },
      { env: ['GH_TOKEN'], line: false },
    ],
    [
      { command: 'npx srv', env: { GH_TOKEN: '${secret:GH}', DB: 'postgres://h/db' } },
      { env: [], line: false },
    ],
    [
      { command: 'npx srv', env: { DB: 'postgres://u:pw@h/db' } },
      { env: ['DB'], line: false },
    ],
    [
      { command: 'npx srv', args: ['--api-key', 'sk-1'] },
      { env: [], line: true },
    ],
    [
      { command: 'npx srv', args: ['--port', '80'] },
      { env: [], line: false },
    ],
    [{ command: 'https://u:pw@mcp.example/sse' }, { env: [], line: true }],
  ]
  for (const [d, want] of cases) expect([d, plainSecrets(d)]).toEqual([d, want])
})
