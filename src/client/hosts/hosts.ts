// `duckdock host add|rm|on|off|ls`: ssh aliases in ~/.config/duckdock/hosts, one per line. "local" is implicit. Hosts set up in
// the app have their Host block in duckdock's own ssh_config (hosts/deploy.ts ssh() passes it with -F).
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { aliasOf, blockError, DEFAULT_BIN, ERRORS, extra, kv, urlBlock, validAlias } from '../../lib/sshconfig.ts'
import { Duration } from '../../lib/time.ts'
import { withLock } from '../../node/flock.ts'
import { configHome } from '../../node/proc.ts'
import { isKind, silentSource } from '../../protocol.ts'

export { validAlias }
export const CONFIG = join(configHome(), 'duckdock') // this machine's client config
export const HOSTS = join(CONFIG, 'hosts')
export const SSH_CONFIG = join(CONFIG, 'ssh_config')

export const readHosts = () =>
  existsSync(HOSTS)
    ? readFileSync(HOSTS, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && l !== 'local')
    : []

// Whole or not at all: each client follows the file (prefs.ts followHosts).
const save = (hosts: string[]) => {
  mkdirSync(dirname(HOSTS), { recursive: true })
  const to = existsSync(HOSTS) ? realpathSync(HOSTS) : HOSTS
  const tmp = `${to}.${process.pid}.tmp`
  writeFileSync(tmp, hosts.map((h) => h + '\n').join(''))
  renameSync(tmp, to)
}

// ~/.ssh/config's Host names the Add host dialog offers: no patterns (* ? !), Match blocks and Include not followed.
const sshAliases = (config: string) =>
  [
    ...new Set(
      config.split('\n').flatMap((l) => /^\s*host(?:\s*=\s*|\s+)(.+)$/i.exec(l)?.[1]!.trim().split(/\s+/) ?? []),
    ),
  ].filter((a) => !/[*?!]/.test(a) && validAlias(a))
const USER_CONFIG = join(homedir(), '.ssh', 'config')
export const readUser = () => {
  try {
    return readFileSync(USER_CONFIG, 'utf8')
  } catch {
    return ''
  }
}
export const readSshAliases = () => sshAliases(readUser())

// duckdock's blocks in ~/.ssh/config (Add host's "Write to ~/.ssh/config"): `# duckdock: <alias>`, that alias's Host
// block, `# duckdock end: <alias>`. A mark without its Host line or its end is the user's. Every other line of the
// file is the user's, kept byte for byte.
const MARK = /^# duckdock: (\S+)\s*$/
const END = (alias: string) => `# duckdock end: ${alias}`
function marked(text: string) {
  const ls = text.split('\n'),
    out = new Map<string, { from: number; to: number }>()
  for (let i = 0; i < ls.length; i++) {
    const a = MARK.exec(ls[i]!)?.[1]
    if (!a || kv(ls[i + 1] ?? '')?.key !== 'host' || aliasOf(ls[i + 1]!) !== a) continue
    let to = i + 2
    while (to < ls.length && ls[to]!.trimEnd() !== END(a) && !['host', 'match'].includes(kv(ls[to]!)?.key ?? '')) to++
    if (ls[to]?.trimEnd() !== END(a)) continue
    out.set(a, { from: i, to })
    i = to
  }
  return out
}
export const readMarked = (text = readUser()) => {
  const ls = text.split('\n')
  return new Map([...marked(text)].map(([a, r]) => [a, ls.slice(r.from + 1, r.to).join('\n')]))
}
// ~/.ssh/config with alias's marked block replaced by raw (null: removed). A new one goes before the first Host or
// Match line: after the file's global options (they stay global), before a Host * (the block wins, as in duckdock's
// own file).
export function withMarked(text: string, alias: string, raw: string | null) {
  if (raw !== null) checkBlock(alias, raw)
  const ls = text.split('\n'),
    r = marked(text).get(alias)
  const block = raw === null ? [] : [`# duckdock: ${alias}`, ...raw.trimEnd().split('\n'), END(alias)]
  if (r) {
    const gap = raw === null && ls[r.to + 1] === '' ? 1 : 0 // a removed block takes its blank line along
    ls.splice(r.from, r.to - r.from + 1 + gap, ...block)
    return ls.join('\n')
  }
  if (raw === null) return text
  const at = ls.findIndex((l) => ['host', 'match'].includes(kv(l)?.key ?? ''))
  if (at < 0) return [...(text.trimEnd() ? [text.trimEnd(), ''] : []), ...block, ''].join('\n')
  ls.splice(at, 0, ...block, '')
  return ls.join('\n')
}
// Whole or not at all, as writeOwn; through a symlink (dotfiles) to its file, with that file's mode.
export function writeUser(text: string) {
  mkdirSync(dirname(USER_CONFIG), { recursive: true, mode: 0o700 })
  const to = existsSync(USER_CONFIG) ? realpathSync(USER_CONFIG) : USER_CONFIG
  const tmp = `${to}.${process.pid}.tmp`
  rmSync(tmp, { force: true }) // a stale one would keep its own mode
  writeFileSync(tmp, text, { mode: existsSync(to) ? statSync(to).mode & 0o777 : 0o600 })
  renameSync(tmp, to)
}
// Under ssh_config's lock (editOwn): two processes adding at once would each write back the list it read. Added or
// removed, a host is off no more (prefs.ts imports this module: loaded here once called).
const onAgain = async (alias: string) => {
  const { readOff, writeOff } = await import('../prefs.ts')
  if (readOff().includes(alias)) writeOff(readOff().filter((h) => h !== alias))
}
export const addAlias = (alias: string) =>
  editOwn(async () => {
    const hosts = readHosts()
    if (!hosts.includes(alias)) save([...hosts, alias])
    await onAgain(alias)
  })
export const removeAlias = (alias: string) =>
  editOwn(async () => {
    const hosts = readHosts()
    if (!hosts.includes(alias)) throw new Error(`${alias} is not in ${HOSTS}`)
    save(hosts.filter((h) => h !== alias))
    await onAgain(alias)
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
  else b.set(alias, checkBlock(alias, raw).trimEnd())
  return ownFile(b)
}
function checkBlock(alias: string, raw: string) {
  if (raw.split('\n').some((l) => l.trimEnd() === END(alias))) throw new Error('the block has its own end mark')
  const e = blockError(raw)
  if (e) throw new Error(`line ${e.line}: ${e.key ? `${e.key} ` : ''}${ERRORS[e.code]}`)
  if (aliasOf(raw) !== alias) throw new Error(`the block is for ${aliasOf(raw)}, not ${alias}`)
  return raw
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
export const lockLimits = { waitMs: 1 * Duration.Minute }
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
// alias's block put back as it was (undefined: none), unchecked: it was saved before. user: its block in ~/.ssh/config.
export const restoreBlock = (alias: string, raw?: string, user = false) =>
  editOwn(() => {
    if (user) {
      const text = readUser(),
        next = withMarked(text, alias, raw ?? null)
      if (next === text) return
      if (next || lstatSync(USER_CONFIG).isSymbolicLink()) writeUser(next)
      else rmSync(USER_CONFIG) // the add made the file: gone with its one block
      return
    }
    const b = readOwn()
    if (raw !== undefined) b.set(alias, raw)
    else if (!b.delete(alias)) return
    writeOwn(ownFile(b))
  })
export const remoteBin = (alias: string) =>
  extra(readOwn().get(alias) ?? readMarked().get(alias) ?? '', 'bin') ?? DEFAULT_BIN

const USAGE =
  'usage: duckdock host add|rm|on|off|hub|unhub <ssh-alias> | host add ssh://[user@]host[:port] [--name <alias>] | host on|off|hub|unhub local | host ls'
export async function main([cmd, alias, flag, name]: string[]) {
  const { deploy, info, setSshHost } = await import('./deploy.ts') // hosts/deploy.ts imports this module
  const { hostNames, readOff, readTrackers, setHostOn, trackersKnown } = await import('../prefs.ts')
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
    // An ssh URL: its block first, then the deploy; a failed deploy puts the old block back (serve's host.add).
    if (cmd === 'add' && alias?.includes('://')) {
      if (flag !== undefined && (flag !== '--name' || !name)) throw new Error(USAGE)
      const u = urlBlock(alias, name),
        was = await setSshHost(u.alias, u.raw)
      try {
        await deploy(u.alias)
      } catch (e) {
        await restoreBlock(u.alias, was)
        throw e
      }
      return void (await addAlias(u.alias))
    }
    const named = !!alias && (alias === 'local' || validAlias(alias))
    if (flag !== undefined && !((flag === '--own' || flag === '--behind') && (cmd === 'hub' || cmd === 'unhub')))
      throw new Error('usage: duckdock host hub|unhub <ssh-alias>|local [--own|--behind]')
    if (named && off.includes(alias) && (cmd === 'hub' || cmd === 'unhub')) throw new Error(`host ${alias} is off`)
    // The hub (hub.ts): "local" may be one; the other hosts are its members. unhub: no hub. moveHub over every host
    // that connects in 15 s: their epochs give the move's; one off line keeps the epoch it has.
    if ((cmd === 'hub' || cmd === 'unhub') && named) {
      const { createClient } = await import('./conn.ts'),
        { moveHub } = await import('../hub.ts')
      // local too: the kits' source moves to it on an unhub (moveHub), from it on a first hub
      const all = [
        ...new Set([
          alias,
          ...hostNames().filter((h) => h !== 'local' || !off.includes('local')),
          ...(off.includes('local') ? [] : ['local']),
        ]),
      ]
      const c = createClient(all, { read: () => readTrackers(), known: trackersKnown, warn: console.error }),
        until = Date.now() + 15_000,
        up = () => c.hosts().filter((h) => h.connected)
      while (Date.now() < until && up().length < all.length) await Bun.sleep(100)
      if (!up().some((h) => h.name === alias)) throw new Error(`host ${alias} is not connected`)
      const failed = await moveHub(
        c.call,
        c.hosts(),
        cmd === 'hub' ? alias : null,
        flag === '--own',
        undefined,
        flag === '--behind',
      ).then(
        () => '',
        (e: Error) => {
          const behind = isKind(e, 'behind'),
            go = silentSource(e) ? '--own' : behind && '--behind',
            text = behind
              ? `not all hosts have the newest files: ${e.message}. After the move a deleted file can come back, and a changed file can become a conflict`
              : e.message
          return go ? `${text}. To go on: duckdock host ${cmd} ${alias} ${go}` : text
        },
      )
      await c.trackersChanged?.() // a hub gets the tracker tokens: done before this exits
      // a member not set up fails the command, yet the hub may stand
      const hub = c.hosts().find((h) => h.hub?.length)?.name
      if (cmd === 'hub' ? hub === alias : !hub) console.log(hub ? `${hub} is the hub` : 'no hub')
      if (failed) console.error(failed)
      return process.exit(failed ? 1 : 0) // exit: the client's reconnect timers would keep it running
    }
    // A host off or on (prefs.ts setHostOn); a running client sees it once it starts again (serve: at once). Off local:
    // its hostd, if one answers, stopped held.
    if ((cmd === 'off' || cmd === 'on') && named) {
      if (alias !== 'local' && !hosts.includes(alias)) throw new Error(`${alias} is not in ${HOSTS}`)
      return void (await setHostOn(alias, cmd === 'on'))
    }
    if (!alias || !validAlias(alias) || (cmd !== 'add' && cmd !== 'rm')) throw new Error(USAGE)
    if (cmd === 'add') {
      await deploy(alias)
      await addAlias(alias)
    } else {
      if (!hosts.includes(alias)) throw new Error(`${alias} is not in ${HOSTS}`)
      const { createClient } = await import('./conn.ts'),
        { removeHost, unlistHost } = await import('../hub.ts'),
        { duckdockHome } = await import('../../node/home.ts')
      // all that may be its hub, local only where its hostd runs: a removal starts none
      const on = hosts.filter((h) => !off.includes(h))
      if (!off.includes('local') && existsSync(join(duckdockHome(), 'hostd.sock'))) on.push('local')
      const c = createClient(on),
        until = Date.now() + 15_000
      while (Date.now() < until && c.hosts().some((h) => !h.connected && !h.error)) await Bun.sleep(100)
      const erased = await removeHost(c, alias, () => unlistHost(alias), console.error)
      console.log(
        erased
          ? `${alias} removed, the shared secrets on it erased`
          : `${alias} removed; it did not answer, so the shared secrets on it stay`,
      )
      return process.exit(0) // the client's reconnect timers would keep it running
    }
  } catch (e) {
    console.error((e as Error).message)
    process.exit(1)
  }
}
