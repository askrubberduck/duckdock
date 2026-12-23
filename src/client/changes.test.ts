import { expect, test } from 'bun:test'

import { changedFiles, diffPicks, watchEdits } from './changes.ts'
import { state } from './store.ts'
import type { ClientUpdate } from './types.ts'

// As git diff -M prints them (hostd's diffRange), with the numstat beside.
const PATCH = `diff --git a/src/app/main.ts b/src/app/main.ts
index 1111111..2222222 100644
--- a/src/app/main.ts
+++ b/src/app/main.ts
@@ -1,3 +1,4 @@
 a
-b
+c
+d
@@ -10,2 +11,2 @@
-x
+y
diff --git a/src/app/ui/new.ts b/src/app/ui/new.ts
new file mode 100644
--- /dev/null
+++ b/src/app/ui/new.ts
@@ -0,0 +1 @@
+hi
diff --git a/old name.txt b/old name.txt
deleted file mode 100644
--- a/old name.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/docs/a.md b/docs/b.md
similarity index 100%
rename from docs/a.md
rename to docs/b.md
diff --git a/logo.png b/logo.png
index 3333333..4444444 100644
Binary files a/logo.png and b/logo.png differ
`
const STAT = [
  { path: 'src/app/main.ts', added: 3, removed: 2, revertable: true },
  { path: 'src/app/ui/new.ts', added: 1, removed: 0 },
  { path: 'old name.txt', added: 0, removed: 1 },
  { path: 'docs/b.md', from: 'docs/a.md', added: 0, removed: 0 },
  { path: 'logo.png', added: 0, removed: 0 },
]

test("changedFiles: status, name over dir, +/- and each file's own patch; renames, deletes and binaries", () => {
  const fs = changedFiles(PATCH, STAT)
  expect(fs.map((f) => [f.status, f.name, f.dir, f.added, f.removed, f.hunks])).toEqual([
    ['M', 'main.ts', 'src/app', 3, 2, 2],
    ['A', 'new.ts', 'src/app/ui', 1, 0, 1],
    ['D', 'old name.txt', '', 0, 1, 1],
    ['R', 'b.md', 'docs', 0, 0, 0],
    ['M', 'logo.png', '', 0, 0, 0],
  ])
  expect(fs[0]!.revertable).toBe(true)
  expect(fs[3]!.prev).toBe('docs/a.md')
  expect(fs[1]!.patch).toBe(
    'diff --git a/src/app/ui/new.ts b/src/app/ui/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/app/ui/new.ts\n@@ -0,0 +1 @@\n+hi\n',
  )
  // No stat (an older shape, or cut): paths and counts from the patch itself.
  expect(changedFiles(PATCH, []).map((f) => [f.path, f.prev, f.added, f.removed])).toEqual([
    ['src/app/main.ts', undefined, 3, 2],
    ['src/app/ui/new.ts', undefined, 1, 0],
    ['old name.txt', undefined, 0, 1],
    ['docs/b.md', 'docs/a.md', 0, 0],
    ['logo.png', undefined, 0, 0],
  ])
  expect(changedFiles('', [])).toEqual([])
})

test("watchEdits: a tool result in the workspace's chats calls once per wait; other workspaces' and turn ends do not", async () => {
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = { on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => fns.delete(fn)) } as never
  state.hosts = [
    {
      name: 'box',
      connected: true,
      projects: [],
      workspaces: [],
      sessions: [
        { id: 's1', workspace: { id: 'w1' } },
        { id: 's2', workspace: { id: 'w2' } },
      ],
    },
  ] as never
  let n = 0
  const off = watchEdits(client, 'box', 'w1', () => n++, 20)
  const ev = (session: string, type: string) =>
    fns.forEach((fn) =>
      fn({
        type: 'event',
        host: 'box',
        event: { type, session, seq: 1, ts: 0, id: 't', output: '', isError: false, turn: 1 } as never,
      }),
    )
  ev('s2', 'tool_result')
  ev('s1', 'assistant_text')
  await Bun.sleep(40)
  expect(n).toBe(0)
  ev('s1', 'tool_result')
  ev('s1', 'tool_result')
  await Bun.sleep(40)
  expect(n).toBe(1)
  ev('s1', 'turn_end') // the app's tick moves on it
  await Bun.sleep(40)
  expect(n).toBe(1)
  off()
  ev('s1', 'tool_result')
  await Bun.sleep(40)
  expect(n).toBe(1)
  state.hosts = []
})

// The app's chip and the TUI's [ ] both step through these picks; a picked turn stays while its turn_end is on its way.
test('diffPicks: order, and which turn stays offered as turns start and end', () => {
  const commits = [
    { sha: 'bbb', subject: 'b', at: 2 },
    { sha: 'aaa', subject: 'a', at: 1 },
  ]
  const base = { def: '', branch: [''], commits: [], lastEnded: 0, pick: '' }
  const cases: [string, Partial<Parameters<typeof diffPicks>[0]>, string[]][] = [
    ['no chat', {}, ['', 'u']],
    [
      'merged PR, bases, commits',
      { def: 'p:7', branch: ['', 'b:main'], commits },
      ['p:7', '', 'b:main', 'u', 'c:bbb', 'c:aaa'],
    ],
    ['ended turns', { lastEnded: 2 }, ['', 'u', 't:1', 't:2']],
    ['a turn runs', { lastEnded: 2, running: 3 }, ['', 'u', 't:1', 't:2', 't:3']],
    [
      'the running turn picked, turnStat gone before turn_end',
      { lastEnded: 2, pick: 't:3' },
      ['', 'u', 't:1', 't:2', 't:3'],
    ],
    ['a commit picked that hostd does not list', { commits, pick: 'c:ccc' }, ['', 'u', 'c:bbb', 'c:aaa', 'c:ccc']],
    ['a listed commit picked: nothing added', { commits, pick: 'c:aaa' }, ['', 'u', 'c:bbb', 'c:aaa']],
    ['an ended turn picked: nothing added', { lastEnded: 2, pick: 't:2' }, ['', 'u', 't:1', 't:2']],
    ['a task: its turns alone', { task: true, commits, lastEnded: 1, running: 2 }, ['t:1', 't:2']],
    ['the picked turn ended', { lastEnded: 3, pick: 't:3' }, ['', 'u', 't:1', 't:2', 't:3']],
    [
      'the running turn over the picked one',
      { lastEnded: 3, running: 4, pick: 't:3' },
      ['', 'u', 't:1', 't:2', 't:3', 't:4'],
    ],
  ]
  for (const [name, o, want] of cases) expect([name, diffPicks({ ...base, ...o })]).toEqual([name, want])
})
