// `duckdock host add|rm|on|off|ls`: ssh aliases in ~/.config/duckdock/hosts, one per line. "local" is implicit. Hosts set up in
// the app have their Host block in duckdock's own ssh_config (deploy.ts ssh() passes it with -F).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { withLock } from '../hostd/flock.ts'
import { aliasOf, blockError, DEFAULT_BIN, ERRORS, extra, kv, validAlias } from './sshconfig.ts'

export { validAlias }
export const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'duckdock') // this machine's client config
const FILE = join(CONFIG, 'hosts')
export const SSH_CONFIG = join(CONFIG, 'ssh_config')

export const readHosts = () =>
  existsSync(FILE)
    ? readFileSync(FILE, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && l !== 'local')
    : []

const save = (hosts: string[]) => {
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, hosts.map((h) => h + '\n').join(''))
}

// ~/.ssh/config's Host names the Add host dialog offers: no patterns (* ? !), Match blocks and Include not followed.
export const sshAliases = (config: string) =>
  [
    ...new Set(
      config.split('\n').flatMap((l) => /^\s*host(?:\s*=\s*|\s+)(.+)$/i.exec(l)?.[1]!.trim().split(/\s+/) ?? []),
    ),
  ].filter((a) => !/[*?!]/.test(a) && validAlias(a))
export const readSshAliases = () => {
  try {
    return sshAliases(readFileSync(join(homedir(), '.ssh', 'config'), 'utf8'))
  } catch {
    return []
  }
}
// Under ssh_config's lock (editOwn): two processes adding at once would each write back the list it read.
export const addAlias = (alias: string) =>
  editOwn(() => {
    const hosts = readHosts()
    if (!hosts.includes(alias)) save([...hosts, alias])
  })
// Off no more either (prefs.ts imports this module: loaded here once called).
export const removeAlias = (alias: string) =>
  editOwn(async () => {
    const hosts = readHosts()
    if (!hosts.includes(alias)) throw new Error(`${alias} is not in ${FILE}`)
    save(hosts.filter((h) => h !== alias))
    const { readOff, writeOff } = await import('./prefs.ts')
    if (readOff().includes(alias)) writeOff(readOff().filter((h) => h !== alias))
  })

// duckdock's ssh_config: its blocks first, then the user's config. ssh keeps the first value it finds, so a block here
// wins and every other alias still resolves. The Includes sit under Match all: after a Host line they would apply to
// that host alone. With -F ssh skips the system file, hence its Include: the one the ssh on PATH reads (Homebrew's is
// under its prefix, not /etc), as `ssh -v -G` reports it.
const HEAD = "# duckdock's own Host blocks (Settings › host › Connection), then your ssh config. Edited by duckdock."
// The last ssh_config ssh reads: the system file comes after the user's, its ssh_config.d/*.conf don't match.
export const systemConfig = (verbose: string) =>
  [...verbose.matchAll(/Reading configuration data (\S*\/ssh_config)$/gm)].at(-1)?.[1] ?? '/etc/ssh/ssh_config'
const verbose = () => {
  try {
    return Bun.spawnSync(['ssh', '-v', '-G', 'duckdock-probe'], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    }).stderr.toString()
  } catch {
    return ''
  } // no ssh
}
let tail: string | undefined
const TAIL = () => (tail ??= `Match all\nInclude ~/.ssh/config\nInclude ${systemConfig(verbose())}\n`)
// Alias -> its block's text, in file order. Before the first Host: the head; from a Match line on: the tail (both rewritten).
export function blocks(text: string) {
  const out = new Map<string, string[]>()
  let cur: string[] | null = null
  for (const l of text.split('\n')) {
    const k = kv(l)?.key
    if (k === 'match') break
    if (k === 'host') out.set(aliasOf(l), (cur = []))
    cur?.push(l)
  }
  return new Map([...out].map(([a, ls]) => [a, ls.join('\n').trimEnd()]))
}
export const ownFile = (b: Map<string, string>) => [HEAD, ...b.values(), TAIL()].join('\n\n')
export const readOwn = () =>
  existsSync(SSH_CONFIG) ? blocks(readFileSync(SSH_CONFIG, 'utf8')) : new Map<string, string>()
// The file with alias's block replaced by raw (null: removed); a new one goes last.
export function withBlock(alias: string, raw: string | null) {
  const b = readOwn()
  if (raw === null) b.delete(alias)
  else {
    const e = blockError(raw)
    if (e) throw new Error(`line ${e.line}: ${e.key ? `${e.key} ` : ''}${ERRORS[e.code]}`)
    if (aliasOf(raw) !== alias) throw new Error(`the block is for ${aliasOf(raw)}, not ${alias}`)
    b.set(alias, raw.trimEnd())
  }
  return ownFile(b)
}
// Whole or not at all: a reader (every ssh duckdock runs) never sees half a file.
export function writeOwn(text: string) {
  mkdirSync(CONFIG, { recursive: true })
  const tmp = `${SSH_CONFIG}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, SSH_CONFIG)
}
// Edits of duckdock's ssh_config and hosts one at a time, each reading the file afresh: a save checks with ssh for
// seconds, and two at once would each write back the file it read before the other's block. In this process a queue;
// across processes (the app's serve, `duckdock host rm`) flock(2) on a lock file beside it (withLock).
const LOCK = `${SSH_CONFIG}.lock`
export const lockLimits = { waitMs: 60_000 }
let editing: Promise<unknown> = Promise.resolve()
export function editOwn<T>(fn: () => T | Promise<T>): Promise<T> {
  const p = editing.then(() =>
    withLock(
      LOCK,
      lockLimits.waitMs,
      `${SSH_CONFIG} is being edited by another duckdock: ${LOCK} held for over ${lockLimits.waitMs / 1000} s`,
      fn,
    ),
  )
  editing = p.catch(() => {})
  return p
}
// alias's block put back as it was (undefined: none), unchecked: it was saved before.
export const restoreBlock = (alias: string, raw?: string) =>
  editOwn(() => {
    const b = readOwn()
    if (raw !== undefined) b.set(alias, raw)
    else if (!b.delete(alias)) return
    writeOwn(ownFile(b))
  })
export const remoteBin = (alias: string) => extra(readOwn().get(alias) ?? '', 'bin') ?? DEFAULT_BIN

export async function main([cmd, alias]: string[]) {
  const { deploy, info } = await import('./deploy.ts') // deploy.ts imports this module
  const { readOff, readTrackers, setHostOn } = await import('./prefs.ts')
  const hosts = readHosts(),
    off = readOff()
  try {
    if (cmd === 'ls') {
      console.log(off.includes('local') ? 'local\toff' : 'local')
      for (const h of hosts) {
        const r = off.includes(h)
          ? 'off'
          : await info(h).then(
              (i) => `ok ${i.version} ${i.platform}`,
              (e) => `unreachable: ${(e as Error).message}`,
            )
        console.log(`${h}\t${r}`)
      }
      return
    }
    const named = !!alias && (alias === 'local' || validAlias(alias))
    if (named && off.includes(alias) && (cmd === 'hub' || cmd === 'unhub')) throw new Error(`host ${alias} is off`)
    // The hub (hub.ts): "local" may be one; the other hosts are its members. unhub: no hub. moveHub over every host
    // that connects in 15 s: their epochs give the move's; one off line keeps the epoch it has.
    if ((cmd === 'hub' || cmd === 'unhub') && named) {
      const { createClient } = await import('./conn.ts'),
        { moveHub } = await import('./hub.ts')
      const all = [...new Set([alias, ...hosts.filter((h) => !off.includes(h))])]
      const c = createClient(all, { read: () => readTrackers() }),
        until = Date.now() + 15_000,
        up = () => c.hosts().filter((h) => h.connected)
      while (Date.now() < until && up().length < all.length) await Bun.sleep(100)
      if (!up().some((h) => h.name === alias)) throw new Error(`host ${alias} is not connected`)
      const failed = await moveHub(c.call, c.hosts(), cmd === 'hub' ? alias : null).then(
        () => '',
        (e: Error) => e.message,
      )
      await c.trackersChanged?.() // a hub gets the tracker tokens: done before this exits
      console.log(cmd === 'hub' ? `${alias} is the hub` : 'no hub')
      if (failed) console.error(failed)
      return process.exit(failed ? 1 : 0) // exit: the client's reconnect timers would keep it running
    }
    // A host off or on (prefs.ts setHostOn); a running client sees it once it starts again. Off local: its hostd, if its
    // socket answers, stopped held through a client of its own.
    if ((cmd === 'off' || cmd === 'on') && named) {
      if (alias !== 'local' && !hosts.includes(alias)) throw new Error(`${alias} is not in ${FILE}`)
      if (cmd === 'on' || alias !== 'local') return void (await setHostOn(alias, cmd === 'on'))
      const { connect } = await import('node:net'),
        { duckdockHome } = await import('../hostd/db.ts')
      const up = await new Promise<boolean>((res) => {
        const s = connect(join(duckdockHome(), 'hostd.sock'))
        s.once('connect', () => (s.destroy(), res(true)))
        s.once('error', () => res(false))
      })
      if (!up) return void (await setHostOn('local', false))
      const { createClient } = await import('./conn.ts')
      const c = createClient(['local'], { read: () => readTrackers() }),
        until = Date.now() + 15_000
      while (Date.now() < until && !c.hosts()[0]?.connected) await Bun.sleep(100)
      if (!c.hosts()[0]?.connected) throw new Error('local hostd is not answering')
      await setHostOn('local', false, c)
      return process.exit(0) // as hub: the client's timers would keep it running
    }
    if (!alias || !validAlias(alias) || (cmd !== 'add' && cmd !== 'rm'))
      throw new Error(
        'usage: duckdock host add|rm|on|off|hub|unhub <ssh-alias> | host on|off|hub|unhub local | host ls',
      )
    if (cmd === 'add') {
      await deploy(alias)
      await addAlias(alias)
    } else {
      await removeAlias(alias)
      await restoreBlock(alias)
    }
  } catch (e) {
    console.error((e as Error).message)
    process.exit(1)
  }
}
