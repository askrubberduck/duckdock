import { expect, test } from 'bun:test'

// Regression (audit 2026-12-09 B1): the host build lacked `open` and `hook`, so a remote chat's BROWSER and codex's
// subagent hook fell into usage() with code 2. Each command that hostd puts in an agent's env must reach its handler.
test.each([
  ['open', ['https://example.com'], 'not in a duckdock chat'],
  ['hook', ['/nonexistent'], 'input of an unknown shape'],
  ['heavy', ['/nonexistent'], ''], // the wrapper runs the program itself
])('host build runs `%s`', (cmd, args, said) => {
  const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/entry.ts`, cmd, ...args], { stdin: new Blob(['x']) })
  const err = r.stderr.toString()
  expect(err).not.toContain('usage: duckdock [hostd')
  expect(err).toContain(said)
  expect(r.exitCode).not.toBe(2)
})
