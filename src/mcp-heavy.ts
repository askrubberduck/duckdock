import { fstatSync, readFileSync, rmSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'

import { setNow } from './heavy-had.ts'
import { hostd, readAskFile } from './mcp-rpc.ts'
import { HEAVY_NOT, isKind, type Result } from './protocol.ts'

// `duckdock heavy <file> <dir> <program> <name> <args>`: a program that a chat's agent started, through the wrapper in
// dir (hostd/heavy-shim.ts). file: hostd's, 0600, with the chat's token. hostd says what it is: not heavy (exit
// HEAVY_NOT: the wrapper runs it), or heavy, and then it ran on another host already or runs here now, timed. Without
// hostd it is not heavy: a command never fails for duckdock's sake.
export async function heavy([file, dir, program, name, ...args]: string[]) {
  const at = (() => {
    try {
      return readAskFile(file!)
    } catch {
      return process.exit(HEAVY_NOT) // the chat is gone
    }
  })()
  const { token, home } = at
  const call = hostd(join(home, 'hostd.sock'))
  const same = (() => {
    const [a, b] = [fstatSync(1), fstatSync(2)]
    return a.dev === b.dev && a.ino === b.ino
  })()
  const had = (() => {
    try {
      return readFileSync(join(dir!, '../had'), 'utf8')
    } catch {
      return process.exit(HEAVY_NOT)
    }
  })()
  const env = setNow(process.env, had, process.env.DUCKDOCK_HAD ?? '')
  const r = await call('heavy.start', { token, name: name!, args, cwd: process.cwd(), env, merged: same }).catch(
    (e: Error) => {
      if (!isKind(e, 'unknown')) return {} as Result<'heavy.start'>
      process.stderr.write(`duckdock: ${e.message}\n`) // it had begun there: never again by itself
      process.exit(1)
    },
  )
  if (!r.id) process.exit(HEAVY_NOT)
  const { there } = r
  const end = (code: number) => process.exit(code === HEAVY_NOT ? 1 : code) // that one makes the wrapper run it
  if (there) {
    const files = [there.out, there.err].filter((x) => x !== undefined)
    process.on('exit', () => files.forEach((f) => rmSync(f, { force: true })))
    for (const to of [process.stdout, process.stderr]) to.on('error', () => end(there.code)) // its reader went
    process.stderr.write(`${there.head}\n`)
    for (const [from, to] of [
      [there.out, process.stdout],
      [there.err, process.stderr],
    ] as const) {
      if (!from) continue
      for await (const b of Bun.file(from).stream())
        if (!to.write(b)) await new Promise((done) => to.once('drain', done))
    }
    return end(there.code)
  }
  const PATH = (process.env.PATH ?? '')
    .split(':')
    .filter((x) => x !== dir && !x.endsWith('.heavy/bin'))
    .join(':')
  const began = Date.now()
  const p = Bun.spawn([program!, ...args], {
    env: { ...process.env, PATH },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, () => p.kill('SIGTERM'))
  await p.exited
  const code = p.exitCode ?? 128 + (constants.signals[p.signalCode as NodeJS.Signals] ?? 0)
  const cpu = Number(p.resourceUsage()?.cpuTime.total ?? 0) / 1000 // it counts the children that ended before it
  await call('heavy.end', { token, id: r.id, code, ms: Date.now() - began, cpu }).catch(() => {})
  end(code)
}
