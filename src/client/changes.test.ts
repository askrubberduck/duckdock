import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { changedFiles, changeTree, diffParams, fileOrder, watchEdits } from './changes.ts'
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

test('changeTree: folders first, by name; a folder of one folder is one row; fileOrder follows it', () => {
  const fs = changedFiles(PATCH, STAT)
  const rows = changeTree(fs).map((r) =>
    r.kind === 'dir' ? `${'  '.repeat(r.depth)}${r.name}/` : `${'  '.repeat(r.depth)}${fs[r.i]!.name}`,
  )
  expect(rows).toEqual(['docs/', '  b.md', 'src/app/', '  ui/', '    new.ts', '  main.ts', 'logo.png', 'old name.txt'])
  const ui = (p: string) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-a\n+b\n`
  const dirs = changeTree(changedFiles(ui('src/app/ui/a.ts') + ui('src/tui/ui/b.ts'), [])).flatMap((r) =>
    r.kind === 'dir' ? [[r.name, r.path]] : [],
  )
  expect(dirs).toEqual([
    ['src', 'src'],
    ['app/ui', 'src/app/ui'],
    ['tui/ui', 'src/tui/ui'],
  ]) // one name, two paths (a list's keys)
  expect(fileOrder(fs, true)).toEqual([3, 1, 0, 4, 2])
  expect(fileOrder(fs, false)).toEqual([0, 1, 2, 3, 4])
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

test('diffParams: each pick as workspace.diff params', () => {
  expect(diffParams('')).toEqual({})
  expect(diffParams('b:main')).toEqual({ base: 'main' })
  expect(diffParams('u')).toEqual({ uncommitted: true })
  expect(diffParams('c:abc')).toEqual({ commit: 'abc' })
  expect(diffParams('t:2', asSessionId('s1'))).toEqual({ sessionId: asSessionId('s1'), turn: 2 })
  expect(diffParams('p:23')).toEqual({ pr: 23 })
})
