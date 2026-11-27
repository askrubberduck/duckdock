// Tests that may start a hostd process (a bridge with no hostd listening starts one) take their homes from here and
// stop it themselves by asking it over its own socket: only the hostd that owns home/hostd.sock answers, so no
// pidfile (stale after a crash, its pid since reused) can point a signal at another process. The preload only
// reports a registered home whose socket still answers. Children a test spawns directly it kills by their handle.
import { existsSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const homes = new Set<string>() // kept after a home is removed: a late hostd recreates it with its socket

// Cleanups for the end of a run, which the preload's afterAll runs: a top-level afterAll of a shared module (a harness)
// runs only with --isolate, where each file loads its own; under --no-isolate a worker loads it once and loses it.
const ends: (() => unknown)[] = []
export const atEnd = (f: () => unknown) => void ends.push(f)
export async function runEnds() {
  for (const f of ends.splice(0)) await f()
}

// An env variable put back as it was: none when it was unset (process.env turns undefined into "undefined").
export const setEnv = (k: string, v: string | undefined) =>
  void (v === undefined ? delete process.env[k] : (process.env[k] = v))

// cond's first truthy value, polled every 20 ms; past ms, a failure naming what was awaited.
export async function until<T>(
  cond: () => T | Promise<T>,
  ms = 10_000,
  what = 'the condition',
): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
    const v = await cond()
    if (v) return v as NonNullable<T>
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`)
  }
}

// reader's next chunk as text. EOF is a failure naming what closed: a read loop that took it as "" would spin
// without yielding, past every test timeout.
export async function more(reader: ReadableStreamDefaultReader<Uint8Array>, what: string) {
  const r = await reader.read()
  if (r.done) throw new Error(`${what} closed its output`)
  return new TextDecoder().decode(r.value)
}

// Whether a process still runs (signal 0 checks, sends nothing).
export const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

// A stand-in command: an executable sh script dir/name running body. Returns its path.
export const sh = (dir: string, name: string, body: string) => (
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }),
  join(dir, name)
)

// A temp dir to use as DUCKDOCK_HOME, registered.
export async function testHome(prefix = 'dd-') {
  const home = await mkdtemp(join(tmpdir(), prefix))
  homes.add(home)
  return home
}
// A home inside a test's own temp dir (DUCKDOCK_HOME=<dir>/home), registered.
export const ownHome = (home: string) => (homes.add(home), home)

// One request to the hostd listening in home; true once it answers. No socket, refused, or silent for ms: false.
async function ask(home: string, method: string, params: object, ms = 3000): Promise<boolean> {
  const path = join(home, 'hostd.sock')
  if (!existsSync(path)) return false
  const answered = Promise.withResolvers<boolean>()
  const timer = setTimeout(() => answered.resolve(false), ms)
  try {
    const s = await Bun.connect({
      unix: path,
      socket: {
        data: () => answered.resolve(true),
        close: () => answered.resolve(false),
        error: () => answered.resolve(false),
      },
    })
    s.write(`${JSON.stringify({ id: 1, method, params })}\n`)
    const ok = await answered.promise
    s.end()
    return ok
  } catch {
    return false // a stale socket file: nothing listens
  } finally {
    clearTimeout(timer)
  }
}

// The hostd listening in a registered home, asked to shut down (forced). Nothing answers: nothing to stop, and
// nothing is signalled. Returns whether one did.
export async function stopHostd(home: string) {
  if (!homes.has(home)) throw new Error(`stopHostd: ${home} is not a test home (testHome/ownHome)`)
  if (!(await ask(home, 'host.shutdown', { force: true }))) return false
  for (const end = Date.now() + 3000; existsSync(join(home, 'hostd.sock')) && Date.now() < end;) await Bun.sleep(50)
  return true
}

// Registered homes where a hostd still answers on its socket. Report only. project.list, not host.info: that one
// runs every tool's --version, over a second on a loaded machine.
export async function leakedHostds(): Promise<string[]> {
  const live = await Promise.all(
    [...homes].map(async (home) => ((await ask(home, 'project.list', {}, 1000)) ? [home] : [])),
  )
  return live.flat()
}
