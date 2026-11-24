import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { editText } from './editor.ts'

test("editText: $VISUAL edits the draft's file, the edit comes back and the file goes; a failed editor changes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-visual-')),
    ed = join(dir, 'ed')
  writeFileSync(ed, '#!/bin/sh\necho "$1" > "$0.path"\nprintf "%s and more\\n" "$(cat "$1")" > "$1"\n')
  chmodSync(ed, 0o755)
  const run = (env: Record<string, string>) => (argv: string[]) =>
    Bun.spawn(argv, { env: { ...process.env, ...env } }).exited
  expect(await editText('draft', run({ VISUAL: ed }))).toBe('draft and more')
  expect(existsSync((await Bun.file(`${ed}.path`).text()).trim())).toBe(false)
  expect(await editText('draft', run({ VISUAL: 'false' }))).toEqual({ code: 1 })
  rmSync(dir, { recursive: true })
})
