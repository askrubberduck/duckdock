// The folder sync's engine (folders/engine.ts) over Mutagen: its commands, its output and the ssh that it runs. Its
// daemon is a child of hostd with a data directory of its own, so nothing here touches the human's own Mutagen.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import type { z } from 'zod'

import { lineBuffer } from '../../lib/lines.ts'
import { quote } from '../../lib/shell-words.ts'
import { Duration } from '../../lib/time.ts'
import { self } from '../../node/bridge.ts'
import { exitOf, runFile, within } from '../../node/proc.ts'
import { type ConflictFile, MAX_FOLDER_FILES, type ProblemFile } from '../../protocol.ts'
import { mutagenSessions } from '../../schema/mutagen.ts'
import { parse } from '../../schema/settings.ts'
import type { FolderEngine, PairId, PairState } from './engine.ts'
import { type MutagenFiles, VERSION } from './mutagen-files.ts'

const START_MS = 15_000,
  CALL_MS = Duration.Minute, // a create or a resume waits for the other machine
  MAX_WAIT_MS = Duration.Minute // between two starts of a daemon that ends
// Mutagen halts a pair by itself, with no option against it, if one side lost its root or all of its files at once.
const HALTED: Record<string, string> = {
  'halted-on-root-deletion': 'the folder was gone on one side. Nothing was deleted on the other side',
  'halted-on-root-emptied': 'all files of the folder are gone on one side. Nothing was deleted on the other side',
  'halted-on-root-type-change': 'the folder is no folder any more on one side. Nothing was changed on the other side',
}
type Session = z.infer<typeof mutagenSessions>[number]
function conflictFile({ root, alphaChanges, betaChanges }: NonNullable<Session['conflicts']>[number]): ConflictFile {
  const path = root ?? ''
  // the one file at path; a folder there, or a link, has more to it than a version to keep
  const file = (all: typeof alphaChanges) =>
    all?.length === 1 && (all[0]!.path ?? '') === path && all[0]!.new?.kind === 'file' && all[0]!.new.digest
  const center = file(alphaChanges),
    there = file(betaChanges)
  return { path, ...(center && there && { center, there }) }
}
const problemFiles = (e: Session['alpha'], center?: true): ProblemFile[] =>
  [...(e?.scanProblems ?? []), ...(e?.transitionProblems ?? [])].map((p) => ({
    path: p.path ?? '',
    error: (p.error ?? '').slice(0, 300),
    ...(center && { center }),
  }))
// A line for each pair, as "dd-<id> HaltedOnRootEmptied".
const STATES = '{{range .}}{{.Name}} {{.Status}}{{"\\n"}}{{end}}'
const nameOf = (id: PairId) => `dd-${id}` // a name starts with a letter
// -i is read as CSV.
const csv = (p: string) => `"${p.replaceAll('"', '""')}"`

// A restored archive has no halts of the pairs that this computer's engine knows, and none may go on without them: the
// next start begins with no data. A mark, as a daemon that a killed hostd left may still write there.
const staleOf = (home: string) => join(home, 'mutagen', 'stale')
export function forgetPairs(home: string) {
  if (existsSync(join(home, 'mutagen', 'data'))) writeFileSync(staleOf(home), '')
}

export function createMutagen(o: {
  home: string
  files: MutagenFiles
  env: () => Promise<Record<string, string>> // what the ssh stand-in needs (folders/link.ts)
  // A pair halted just now. The daemon knows it only till it ends: after that it reads the folder as it then is.
  halted: (id: PairId, why: string) => void
  log: (s: string) => void
}): FolderEngine {
  const data = join(o.home, 'mutagen', 'data'),
    ssh = join(o.home, 'mutagen', 'ssh')
  // No autostart: a command would start a daemon of its own, out of this hostd's hands.
  const env = { MUTAGEN_DATA_DIRECTORY: data, MUTAGEN_SSH_PATH: ssh, MUTAGEN_DISABLE_AUTOSTART: '1' }
  const quit = new AbortController()
  let bin = '', // of the daemon that runs
    starts: Promise<void> | undefined, // a start under way
    answers = false, // the daemon does
    child: Bun.Subprocess | undefined,
    monitor: Bun.Subprocess | undefined,
    wait = 1000,
    rest = 0, // no start before
    cleared = false, // its end is wanted
    timer: Timer | undefined

  async function run(args: string[], timeoutMs: number = CALL_MS) {
    const r = await runFile([bin, ...args], { env, timeoutMs, signal: quit.signal })
    if (r.code === 0) return r.stdout
    // it draws its progress with \r before the error
    const said = r.stderr
      .trim()
      .split(/[\r\n]+/)
      .at(-1)!
    throw new Error(said.replace(/^Error: /, '') || `mutagen ${args[1]} gave no answer`)
  }
  const ok = (args: string[]) =>
    run(args, START_MS).then(
      () => true,
      () => false,
    )
  // Mutagen's ssh: the host that it names is the pair. The machine chooses its program itself, so the command only tells
  // the agent's start from Mutagen's own tries to install one there. The machine does that, so those and scp fail.
  function standIns() {
    mkdirSync(ssh, { recursive: true, mode: 0o700 })
    const put = (name: string, body: string) => writeFileSync(join(ssh, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
    put('scp', 'echo "each machine installs its own agent" >&2\nexit 1')
    put(
      'ssh',
      `while :; do case "$1" in --) shift; break;; -[oFiIJlpbcDELRWmSQ]) shift 2;; -*) shift;; *) break;; esac; done
case "$2" in *synchronizer*) exec ${[...self(), 'hostd', '--folder'].map(quote).join(' ')} "$1";; esac
echo "no command runs there" >&2
exit 1`,
    )
  }
  // Each halt as it comes, from the daemon's own stream of states. A new stream tells all states first, and so does each
  // list of a pass: a gap here loses no halt that still holds.
  async function watch(daemon: Bun.Subprocess) {
    let said = ''
    for (let pause = 1000; child === daemon && !quit.signal.aborted; pause = Math.min(pause * 2, MAX_WAIT_MS)) {
      const at = Date.now()
      let why: string
      try {
        const m = (monitor = Bun.spawn([bin, 'sync', 'monitor', '--template', STATES], {
          env: { ...process.env, ...env },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'ignore',
        }))
        const read = async () => {
          const buf = lineBuffer(1 << 20),
            dec = new TextDecoder()
          for await (const b of m.stdout) for (const l of buf.push(dec.decode(b, { stream: true }))) halt(l)
        }
        // its end too: Bun may lose that of the stream
        await Promise.race([read(), exitOf(m).then(() => Bun.sleep(500))])
        m.kill()
        why = `it ended (${await exitOf(m)})`
      } catch (e) {
        monitor?.kill()
        why = (e as Error).message
      }
      if (child !== daemon || quit.signal.aborted || cleared) return
      if (Date.now() - at > MAX_WAIT_MS) pause = 1000
      if (why !== said) o.log(`folders: the watch of halted pairs: ${(said = why)}`)
      await Bun.sleep(pause)
    }
  }
  function halt(line: string) {
    const [name, state = ''] = line.split(' ')
    if (!name?.startsWith('dd-') || !state.startsWith('Halted')) return
    const status = state.replace(/\B[A-Z]/g, '-$&').toLowerCase()
    o.halted(name.slice(3), HALTED[status] ?? status)
  }
  const stopDaemon = async () => {
    for (let i = 0; i < 20 && (await ok(['daemon', 'stop'])); i++) await Bun.sleep(100)
  }
  const dropData = () => {
    const tmp = join(o.home, 'tmp', `mutagen-${randomUUID()}`)
    renameSync(data, tmp)
    void rm(tmp, { recursive: true, force: true }).catch(() => {}) // a hostd's start empties tmp
    rmSync(staleOf(o.home), { force: true })
  }
  async function begin() {
    mkdirSync(data, { recursive: true, mode: 0o700 })
    standIns()
    // One that a killed hostd left holds the lock on the data, and an old token. It answers till it has ended. First
    // what halted in it since.
    await run(['sync', 'list', '--template', STATES], START_MS).then(
      (text) => text.split('\n').forEach(halt),
      () => {}, // there is none
    )
    await stopDaemon()
    if (existsSync(staleOf(o.home))) {
      dropData()
      mkdirSync(data, { mode: 0o700 })
    }
    const link = await o.env()
    quit.signal.throwIfAborted()
    const p = (child = Bun.spawn([bin, 'daemon', 'run'], {
      env: { ...process.env, ...env, ...link },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    }))
    const at = Date.now()
    const ended = exitOf(p).then((code) => {
      answers = false
      child = undefined
      monitor?.kill()
      if (quit.signal.aborted || cleared) return
      wait = Date.now() - at > MAX_WAIT_MS ? 1000 : Math.min(wait * 2, MAX_WAIT_MS)
      rest = Date.now() + wait
      o.log(`the folder sync engine ended (${code}): it starts again in ${wait / 1000} s`)
      timer = setTimeout(() => void ready().catch(() => {}), wait) // a pass says why not
    })
    while (child === p && Date.now() - at < START_MS) {
      if (await ok(['sync', 'list'])) {
        answers = child === p && !quit.signal.aborted
        if (answers) return void watch(p)
      }
      await Bun.sleep(100)
    }
    // No other starts before it has ended: its end clears child, which is that of the next one by then.
    p.kill()
    await within(ended, 5000, () => p.kill('SIGKILL'))
    await ended
    throw new Error('the folder sync engine did not start')
  }
  async function ready() {
    const { mutagen } = o.files.ready() // first: it says what it waits for
    quit.signal.throwIfAborted()
    if (answers) return
    if (!starts) {
      if (Date.now() < rest) throw new Error('the folder sync engine starts again')
      bin = mutagen
      cleared = false
      starts = begin().finally(() => (starts = undefined))
    }
    await starts
  }
  const sync = async (...args: string[]) => {
    if (!answers) throw new Error('the folder sync engine does not run')
    return run(['sync', ...args])
  }
  const one = (verb: string) => (id: PairId) => sync(verb, nameOf(id)).then(() => {})

  async function list() {
    const all = parse(mutagenSessions, JSON.parse(await sync('list', '--template', '{{json .}}')), 'mutagen sync list')
    return all.flatMap((s): PairState[] => {
      if (!s.name?.startsWith('dd-')) return []
      const status = s.status ?? '',
        connected = !!s.alpha?.connected && !!s.beta?.connected,
        halted = status.startsWith('halted-'),
        error = halted ? (HALTED[status] ?? status) : s.lastError
      return [
        {
          id: s.name.slice(3),
          paused: !!s.paused,
          connected,
          status: halted ? 'halted' : connected && status === 'watching' && s.successfulCycles ? 'ok' : 'busy',
          ...(error && { error }),
          problems: [s.alpha, s.beta].reduce(
            (sum, e) =>
              sum
              + (e?.scanProblems?.length ?? 0)
              + (e?.excludedScanProblems ?? 0)
              + (e?.transitionProblems?.length ?? 0)
              + (e?.excludedTransitionProblems ?? 0),
            0,
          ),
          conflicts: (s.conflicts?.length ?? 0) + (s.excludedConflicts ?? 0),
          conflictFiles: (s.conflicts ?? []).slice(0, MAX_FOLDER_FILES).map(conflictFile),
          problemFiles: [...problemFiles(s.alpha, true), ...problemFiles(s.beta)].slice(0, MAX_FOLDER_FILES),
        },
      ]
    })
  }
  // The pairs that run: neither paused nor halted (a halted one stays stopped, kits-hub.md).
  const running = async () => (await list()).filter((s) => !s.paused && s.status !== 'halted')

  return {
    version: VERSION,
    used: () => existsSync(data),
    ready,
    list,
    async keep({ id, root, ignore }) {
      // Mutagen takes any other text for a URL if it can; a path from / never is one.
      if (!isAbsolute(root)) throw new Error(`${root} is not a path from /`)
      await sync(
        'create',
        '--no-global-configuration', // ~/.mutagen.yml is the human's
        '--name',
        nameOf(id),
        '--mode',
        'two-way-safe',
        ...ignore.map((p) => `--ignore=${csv(p)}`),
        root,
        `${id}:~`,
      )
    },
    pause: one('pause'),
    resume: one('resume'),
    end: one('terminate'),
    // A resume of a pair that runs does nothing: only a pause and a resume make its watch again.
    async rewatch() {
      if (!answers) return
      for (const { id } of await running()) {
        await one('pause')(id)
        await one('resume')(id)
      }
    },
    // A flush scans both sides in full. One that is not connected cannot take it.
    async recheck() {
      if (!answers) return
      const ids = (await running()).filter((s) => s.connected).map((s) => nameOf(s.id))
      if (ids.length) await sync('flush', '--skip-wait', ...ids)
    },
    async clear() {
      if (!existsSync(data)) return
      bin = o.files.ready().mutagen // a daemon that a killed hostd left ends by a command alone
      await starts?.catch(() => {})
      cleared = true
      clearTimeout(timer)
      await stopDaemon()
      const p = child
      if (p) {
        p.kill()
        const ended = exitOf(p).then(() => {})
        await within(ended, 5000, () => p.kill('SIGKILL'))
        await ended
      }
      quit.signal.throwIfAborted()
      dropData()
    },
    stop() {
      quit.abort(new Error('duckdock stops'))
      clearTimeout(timer)
      monitor?.kill()
      child?.kill() // it saves and ends
    },
  }
}
