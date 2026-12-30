// A host over ssh: its config, the check, and duckdock's binary put there.
import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { aliasOf, DEFAULT_BIN, extra, kv, resolved, type Resolved, validKeyFile } from '../../lib/sshconfig.ts'
import { Duration } from '../../lib/time.ts'
import { exitOf, runFile } from '../../node/proc.ts'
import { type HostInfo, rpcError } from '../../protocol.ts'
import {
  editOwn,
  readMarked,
  readOwn,
  readSshAliases,
  readUser,
  remoteBin,
  SSH_CONFIG,
  withBlock,
  withMarked,
  writeOwn,
  writeUser,
} from './hosts.ts'

// DUCKDOCK_SSH replaces the ssh command (e.g. "ssh -F /tmp/cfg"; tests point it at a local script) and with it
// duckdock's ssh_config, which is otherwise passed once it exists. config: another -F file (a draft's). batch false:
// ssh may ask (a password, in a terminal).
export const ssh = (
  config = process.env.DUCKDOCK_SSH || !existsSync(SSH_CONFIG) ? undefined : SSH_CONFIG,
  batch = true,
) => [
  ...(process.env.DUCKDOCK_SSH ?? 'ssh').split(/\s+/).filter(Boolean),
  ...(config ? ['-F', config] : []),
  ...(batch ? ['-o', 'BatchMode=yes'] : []),
  '-o',
  'ConnectTimeout=10',
]
export const TARGETS: Record<string, string> = {
  'Linux x86_64': 'linux-x64',
  'Linux aarch64': 'linux-arm64',
  'Darwin arm64': 'darwin-arm64',
}

// The build for a target found beside this binary (or in dist/): the host build (src/hostd/entry.ts: hostd and the
// remote panel, no TUI) first; else the full one. No build next to it (brew, `bun run build`): a compiled duckdock
// stands in for its own platform.
// Where a build named so may be: beside this binary, the .app's Resources, the .deb's lib, dist/ from source; each also
// compressed (.zst: the .app; .gz: the .deb) unless plain (one to run here).
const builds = (name: string, packed = true) => {
  const exeDir = dirname(process.execPath) // .app: sidecar in Contents/MacOS, host builds in Contents/Resources; .deb: /usr/bin, /usr/lib/duckdock
  return [
    join(exeDir, name),
    join(exeDir, '../Resources', name),
    join(exeDir, '../lib/duckdock', name),
    join(import.meta.dir, '../../../dist', name),
  ].flatMap((p) => (packed ? [p, p + '.zst', p + '.gz'] : [p]))
}
export function buildFor(target: string) {
  const self = Bun.main.includes('$bunfs') && target === `${process.platform}-${process.arch}` ? [process.execPath] : []
  return [...builds(`duckdock-host-${target}`), ...self, ...builds(`duckdock-${target}`)].find(existsSync)
}
// What goes over ssh for a build, and the host's command that unpacks it from stdin: the fewest bytes the host can
// unpack. A .zst as is where the host has zstd; else gzip (a .gz as is, the rest gzipped here).
export async function payload(bin: string, zstd: boolean): Promise<{ bytes: Uint8Array<ArrayBuffer>; unpack: string }> {
  const raw = await Bun.file(bin).bytes()
  if (bin.endsWith('.gz')) return { bytes: raw, unpack: 'gunzip -c' }
  if (bin.endsWith('.zst') && zstd) return { bytes: raw, unpack: 'zstd -dc' }
  const plain = bin.endsWith('.zst') ? new Uint8Array(Bun.zstdDecompressSync(raw)) : raw
  return { bytes: new Uint8Array(Bun.gzipSync(plain)), unpack: 'gunzip -c' }
}
// Whether the host can unpack zstd; asked only for a .zst.
const hasZstd = async (alias: string, bin: string) =>
  bin.endsWith('.zst') && (await runFile([...ssh(), alias, 'command -v zstd'], { timeoutMs: 30_000 })).code === 0
// Streamed over ssh (not scp) so DUCKDOCK_SSH covers every hop; `then` runs after it is in place. No checksum of
// ours: ssh keeps the bytes whole, and a stream cut short fails the unpack before the mv.
export async function upload(alias: string, bin: string, to: string, then = '') {
  const { bytes, unpack } = await payload(bin, await hasZstd(alias, bin))
  return run(
    [
      ...ssh(),
      alias,
      `mkdir -p $(dirname ${to}) && ${unpack} > ${to}.tmp.$$ && chmod +x ${to}.tmp.$$ && mv ${to}.tmp.$$ ${to}${then}`,
    ],
    Duration.Minute + bytes.length / 50,
    new Blob([bytes]),
  ) // at least ~50 KB/s, plus a minute; $$: two clients at once don't share a tmp
}

async function run(argv: string[], timeoutMs: number, stdin?: Blob) {
  const { code, stdout, stderr } = await runFile(argv, { stdin, timeoutMs })
  if (code !== 0)
    throw new Error(
      `${argv.join(' ')}: ${stderr.trim() || (code === null ? `no answer in ${Math.round(timeoutMs / 1000)} s` : `exit ${code}`)}`,
    )
  return stdout.trim()
}

// One-shot host.info through the remote bridge. stdin stays open until the reply: the bridge
// exits as soon as its stdin closes.
export async function info(alias: string): Promise<HostInfo> {
  const p = Bun.spawn([...ssh(), alias, remoteBin(alias), 'hostd', '--bridge'], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  void p.stdin.write('{"id":1,"method":"host.info","params":{}}\n')
  void p.stdin.flush()
  let timedOut = false
  const cap = setTimeout(() => ((timedOut = true), p.kill()), 30_000) // a host that accepts ssh but never answers
  let out = ''
  const read = (async () => {
    for await (const c of p.stdout.pipeThrough(new TextDecoderStream())) if ((out += c).includes('\n')) break
  })()
  await Promise.race([read, exitOf(p).then(() => Bun.sleep(1000))]) // ssh gone with its stdout EOF lost
  clearTimeout(cap)
  try {
    void p.stdin.end()
  } catch {} // ssh already gone
  if (!out.includes('\n'))
    throw new Error(
      `${alias}: ${timedOut ? 'no reply from hostd in 30 s' : (await Promise.race([new Response(p.stderr).text(), Bun.sleep(1000).then(() => '')])).trim() || 'no reply from hostd'}`,
    )
  const m = JSON.parse(out.split('\n')[0]!)
  if (m.error) throw rpcError(m.error)
  return m.result
}

const STOP =
  ' && { p=$(cat ~/.duckdock/hostd.pid 2>/dev/null) && kill $p 2>/dev/null && for i in $(seq 20); do kill -0 $p 2>/dev/null || break; sleep 0.25; done; true; }'

// Copies the matching build to the host's remote binary (default ~/.duckdock/bin/duckdock). The binary is streamed over ssh (not scp)
// so DUCKDOCK_SSH covers every hop. Unless kill is false (the caller stops it with host.shutdown), a
// running old hostd is stopped via its pidfile
// (ponytail: stale pidfile after kill -9 could hit a reused pid of the same user; rare).
export async function deploy(alias: string, log: (s: string) => void = console.log, kill = true) {
  const uname = await run([...ssh(), alias, 'uname', '-sm'], 30_000)
  const target = TARGETS[uname]
  if (!target) throw new Error(`${alias}: unsupported platform "${uname}"`)
  const bin = buildFor(target)
  if (!bin) throw new Error(`no duckdock-host-${target} build found; run \`bun run dist\``)
  log(`${alias}: deploying ${bin}`)
  await upload(alias, bin, remoteBin(alias), kill ? STOP : '')
  const { version, tools } = await info(alias)
  const missing = Object.entries(tools)
    .filter(([, v]) => !v)
    .map(([k]) => k)
  log(`${alias}: duckdock ${version}${missing.length ? `; missing: ${missing.join(', ')}` : ''}`)
}

// A draft block in a -F file of its own: duckdock's file with the block replaced, deleted after fn.
const withDraft = <T>(alias: string, raw: string, fn: (config: string) => Promise<T>) =>
  inFile(withBlock(alias, raw), fn)
async function inFile<T>(text: string, fn: (config: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'dd-ssh-'))
  try {
    await writeFile(join(dir, 'ssh_config'), text)
    return await fn(join(dir, 'ssh_config'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// What an alias resolves to (`ssh -G`); an alias ssh can't parse the config for has its name alone.
const resolve = (alias: string, config?: string) =>
  runFile([...ssh(config), '-G', alias], { timeoutMs: 10_000 }).then((r) => (r.code === 0 ? resolved(r.stdout) : null))
// The Add host list: duckdock's own blocks, then ~/.ssh/config's aliases (own: duckdock's marked block there too).
export async function sshHosts() {
  const own = readOwn(),
    marked = readMarked()
  return Promise.all(
    [...new Set([...own.keys(), ...readSshAliases()])].map(async (alias) => ({
      alias,
      own: own.has(alias) || marked.has(alias),
      ...(await resolve(alias)),
    })),
  )
}
// A block for the host form: duckdock's own as written; another's as ssh resolves it (read-only, or copied in).
export async function sshHost(alias: string) {
  const raw = readOwn().get(alias) ?? readMarked().get(alias)
  if (raw) return { raw, own: true, bin: extra(raw, 'bin') }
  const r = await resolve(alias)
  if (!r) throw new Error(`ssh cannot resolve ${alias}`)
  return {
    raw: [
      `Host ${alias}`,
      ...(
        [
          ['HostName', r.hostname],
          ['User', r.user],
          ['Port', r.port === 22 ? '' : r.port],
          ['IdentityFile', r.identity],
          ['ProxyJump', r.jump],
        ] as const
      )
        .filter(([, v]) => v)
        .map(([k, v]) => `  ${k} ${v}`),
    ].join('\n'),
    own: false,
  }
}
// Saved only once ssh reads the whole file back: a bad option there would break every host. Resolves to the block it
// replaced (undefined: none), for restoreBlock. user: into ~/.ssh/config, marked; a block marked there already stays
// there.
export const setSshHost = (alias: string, raw: string, user = false) =>
  editOwn(async () => {
    const inUser = user || readMarked().has(alias),
      was = (inUser ? readMarked() : readOwn()).get(alias)
    const base = inUser ? readUser() : '',
      text = inUser ? withMarked(base, alias, raw) : withBlock(alias, raw)
    await inFile(text, async (config) => {
      const { code, stderr } = await runFile([...ssh(config), '-G', alias], { timeoutMs: 10_000 })
      // "<tmp file>: line 4: Bad configuration option: bogus": the reason; the line is the file's, not the block's
      if (code !== 0)
        throw new Error(
          stderr
            .split('\n')[0]!
            .replace(config, '')
            .replace(/^: (line \d+: )?/, '') || `ssh -G: exit ${code}`,
        )
    })
    // another program may have written ~/.ssh/config during the check: the block goes into what is there now
    if (inUser) writeUser(readUser() === base ? text : withMarked(readUser(), alias, raw))
    else writeOwn(text)
    return was
  })

// An ssh for a terminal on this machine, up to its destination: ssh may ask (a password). first: options that win over
// the target's. A draft's own lines go as -o options (ssh keeps the first value), so no temp file outlives the call.
export function terminalSsh(target: { alias?: string; raw?: string }, first: string[] = []) {
  const alias = target.raw ? aliasOf(target.raw) : (target.alias ?? '')
  const own = (target.raw ?? '').split('\n').flatMap((l) => {
    const x = kv(l)
    return x && x.key !== 'host' && x.key !== 'include' ? ['-o', `${x.key}=${x.value}`] : [] // ssh refuses -o Include
  })
  return [...ssh(undefined, false), ...first, ...own, alias]
}
// fn with the target's alias and the -F file it resolves in (a draft's own, while fn runs).
export const withTarget = <T>(
  target: { alias?: string; raw?: string },
  fn: (alias: string, config?: string) => Promise<T>,
) =>
  target.raw ? withDraft(aliasOf(target.raw), target.raw, (c) => fn(aliasOf(target.raw!), c)) : fn(target.alias ?? '')

// A new ed25519 key without a passphrase at ~/.ssh/<name>, for a host that has no key of this machine yet (keyLogin
// puts it there). Refused where a file of that name is: it may be a key in use.
export async function newKey(name: string) {
  if (!validKeyFile(name)) throw new Error(`${name}: a key file name has letters, digits, ., _ and -`)
  const p = join(homedir(), '.ssh', name)
  if (existsSync(p) || existsSync(`${p}.pub`)) throw new Error(`~/.ssh/${name} exists`)
  await mkdir(dirname(p), { recursive: true, mode: 0o700 })
  await run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', `duckdock-${name}`, '-f', p], 15_000)
  return `~/.ssh/${name}`
}
// The one password login that adds key's .pub to the host's authorized_keys, for a terminal on this machine: once, no
// duplicate, ~/.ssh 700 and the file 600. The key goes as the script's $0, its type and base64 only (checked: no
// quote or ; can reach the shell); the comment stays here. Public keys are off, or an agent's keys use up the tries.
// target: as check's (terminalSsh).
export async function keyLogin(target: { alias?: string; raw?: string }, key: string) {
  const pub = (await readFile(key.replace(/^~(?=\/)/, homedir()) + '.pub', 'utf8')).trim().split(/\s+/)
  if (!/^[\w@.-]+$/.test(pub[0] ?? '') || !/^[A-Za-z0-9+/]+=*$/.test(pub[1] ?? ''))
    throw new Error(`${key}.pub is no public key`)
  const f = '~/.ssh/authorized_keys'
  const script = [
    'umask 077',
    'mkdir -p ~/.ssh',
    'chmod 700 ~/.ssh',
    `touch ${f}`,
    `chmod 600 ${f}`,
    `if grep -v "^[[:space:]]*#" ${f} | grep -qF "$0"; then echo "duckdock: the key is there already"; else { [ -z "$(tail -c1 ${f})" ] || echo; echo "$0"; } >> ${f} && echo "duckdock: key added to ${f}"; fi`,
  ].join(' && ')
  return [
    ...terminalSsh(target, [
      '-o',
      'PubkeyAuthentication=no',
      '-o',
      'PreferredAuthentications=keyboard-interactive,password',
    ]),
    `sh -c '${script}' '${pub[0]} ${pub[1]}'`,
  ]
}

export type Step = 'resolve' | 'connect' | 'platform' | 'hostd' | 'logout' | 'admin'
// ok detail: resolve "user@host:port[ via jump]", connect the login's uid (`id -u`), platform `uname -sm`, hostd its version ("" = not there: deploy puts it), admin an Admin.
// The facts go as fields, never parsed from a detail: resolve user and hostname, connect root (uid 0, rootLogin),
// admin admin, logout stops.
// logout: stops when logind ends the login's processes at logout (KillUserProcesses) and the login has no linger: its
// systemd user manager goes too, and hostd with it. A warning, never a failure, as admin's none.
// admin asks no password: none is no failure (a host to add needs no sudo), only what preparing the server may do.
// fail: why is ssh's last stderr line, detail all of it; key: an unknown host key's fingerprint (scanKey), for trustKey.
export type CheckStep = {
  step: Step
  state: 'run' | 'ok' | 'fail'
  ms?: number
  detail?: string
  why?: string
  key?: string
  user?: string
  hostname?: string
  root?: boolean
  admin?: Admin
  stops?: boolean
}
type StepOk = Pick<CheckStep, 'detail' | 'user' | 'hostname' | 'root' | 'admin' | 'stops'>
// Check connection: the alias (raw: a draft block for it) step by step, stopping at the first failure. Resolves to ok.
// signal: its UI gone; the running step's ssh is killed and nothing more is emitted.
export async function check(
  target: { alias?: string; raw?: string },
  emit: (s: CheckStep) => void,
  signal?: AbortSignal,
) {
  const alias = target.raw ? aliasOf(target.raw) : (target.alias ?? '')
  const go = async (config?: string) => {
    const bin = target.raw ? (extra(target.raw, 'bin') ?? DEFAULT_BIN) : remoteBin(alias)
    let r: Resolved | null = null
    // A probe that fails (a timeout, rc noise) reads as none: it never keeps a host from being added. Its UI gone
    // (aborted): nothing more is emitted.
    const probe = <T>(cmd: string, read: (out: string) => T, none: T) =>
      sh([...ssh(config), alias, cmd], 15_000, false, signal)
        .then(read)
        .catch((e: unknown) => {
          if (signal?.aborted) throw e
          return none
        })
    const steps: [Step, () => Promise<string | StepOk>][] = [
      [
        'resolve',
        async () => {
          r = resolved(await sh([...ssh(config), '-G', alias], 10_000, false, signal))
          const { user, hostname } = r
          return { detail: `${user}@${hostname}:${r.port}${r.jump ? ` via ${r.jump}` : ''}`, user, hostname }
        },
      ],
      [
        'connect',
        async () => {
          try {
            // the last line: a login's rc may print before it
            const detail = await sh([...ssh(config), alias, 'id', '-u'], 30_000, false, signal)
            return { detail, root: detail.split('\n').at(-1)?.trim() === '0' }
          } catch (e) {
            const k =
              UNKNOWN_KEY.test((e as { detail?: string }).detail ?? '') && (await scanKey(alias, config, signal))
            throw k ? Object.assign(e as Error, { key: k.key }) : e
          }
        },
      ],
      [
        'platform',
        async () => {
          const u = await sh([...ssh(config), alias, 'uname', '-sm'], 30_000, false, signal)
          if (!TARGETS[u]) throw Object.assign(new Error(`unsupported platform "${u}"`), { detail: u })
          return u
        },
      ],
      ['hostd', () => sh([...ssh(config), alias, bin, '--version'], 15_000, true, signal)],
      ['logout', () => probe(LOGOUT, stopsOf, false).then((stops) => ({ stops }))],
      ['admin', () => probe(ADMIN, adminOf, 'none' as Admin).then((admin) => ({ detail: admin, admin }))],
    ]
    for (const [step, fn] of steps) {
      if (signal?.aborted) return false
      emit({ step, state: 'run' })
      const t0 = performance.now(),
        ms = () => Math.round(performance.now() - t0)
      try {
        const out = await fn()
        emit({ step, state: 'ok', ms: ms(), ...(typeof out === 'string' ? { detail: out } : out) })
      } catch (e) {
        if (signal?.aborted) return false
        const { detail, key } = e as { detail?: string; key?: string }
        emit({ step, state: 'fail', ms: ms(), why: (e as Error).message, detail, key })
        return false
      }
    }
    return true
  }
  return target.raw ? withDraft(alias, target.raw, go) : go()
}
// The login's admin rights, asking no password: root; sudo -n passes (nopass); else a sudo, wheel or admin group means
// sudo with a password (pass); else none. One line with no "!" or newline: a csh login shell
// runs it. The last line: a login's rc may print before it.
export type Admin = 'root' | 'nopass' | 'pass' | 'none'
const ADMIN = `sh -c 'if [ "$(id -u)" = 0 ]; then echo root; elif command -v sudo >/dev/null && sudo -n true 2>/dev/null; then echo nopass; elif command -v sudo >/dev/null && id -Gn | tr " " "\\n" | grep -qxE "sudo|wheel|admin"; then echo pass; else echo none; fi'`
const adminOf = (out: string): Admin => {
  const a = out.split('\n').at(-1)?.trim()
  if (a === 'root' || a === 'nopass' || a === 'pass' || a === 'none') return a
  throw Object.assign(new Error('no answer about admin rights'), { detail: out })
}
// BatchMode's refusal of a host key it can't confirm: an unknown one or a changed one alike (scanKey tells them apart).
const UNKNOWN_KEY = /Host key verification failed/
// logind's KillUserProcesses ("b true") and the login's Linger, on one line; nothing without loginctl (macOS). One line
// with no "!": a csh login shell runs it. The last line: a login's rc may print before it.
const LOGOUT = `sh -c 'command -v loginctl >/dev/null || exit 0; echo "$(busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager KillUserProcesses 2>/dev/null) linger=$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"'`
const stopsOf = (out: string) => /\btrue linger=no$/.test(out.split('\n').at(-1)?.trim() ?? '')
// The known_hosts files ssh reads for the alias (`ssh -G`); ssh adds a key to the first.
async function knownFiles(alias: string, config?: string) {
  const g = await runFile([...ssh(config), '-G', alias], { timeoutMs: 10_000 })
  return (g.code === 0 && /^userknownhostsfile (.+)$/m.exec(g.stdout)?.[1]?.trim().split(/\s+/)) || []
}
// The key the host offers, only if ssh knows none for it: a connect with accept-new against a copy of the known_hosts
// files, trying no auth. ssh refuses a changed key and writes nothing; a new one it appends to the copy. key: "<TYPE>
// SHA256:…" (ssh-keygen -l); lines: what ssh appended; file: where ssh adds keys. null: no new key.
// ponytail: a known_hosts path with spaces splits wrong (ssh -G prints it unquoted); quote-aware split if one shows up.
async function scanKey(alias: string, config?: string, signal?: AbortSignal) {
  const files = await knownFiles(alias, config)
  if (!files.length) return null
  const dir = await mkdtemp(join(tmpdir(), 'dd-key-'))
  const copy = join(dir, 'known_hosts'),
    added = join(dir, 'added')
  try {
    const known = (await Promise.all(files.map((f) => readFile(f, 'utf8').catch(() => ''))))
      .map((t) => (t && !t.endsWith('\n') ? t + '\n' : t))
      .join('')
    await writeFile(copy, known)
    await runFile(
      [
        ...ssh(config),
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        `UserKnownHostsFile="${copy}"`,
        '-o',
        'PreferredAuthentications=none',
        alias,
        'true',
      ],
      { timeoutMs: 30_000, signal },
    )
    const lines = (await readFile(copy, 'utf8')).slice(known.length)
    if (!lines.trim()) return null
    await writeFile(added, lines)
    const m = /(SHA256:\S+).*\((\w+)\)\s*$/m.exec(
      (await runFile(['ssh-keygen', '-lf', added], { timeoutMs: 5_000 })).stdout,
    )
    return m ? { key: `${m[2]} ${m[1]}`, lines, file: files[0]! } : null
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
// Trusts the key a check showed (CheckStep key): scanned again and added where ssh adds keys, only while the host still
// offers that key and ssh knows none for it. The lines come from this side's scan, never from the caller.
export async function trustKey(target: { alias?: string; raw?: string }, key: string) {
  const alias = target.raw ? aliasOf(target.raw) : (target.alias ?? '')
  const go = async (config?: string) => {
    const k = await scanKey(alias, config)
    if (k?.key !== key) throw new Error(k ? 'the host key changed since the check' : 'the host offered no new key')
    await mkdir(dirname(k.file), { recursive: true, mode: 0o700 })
    const was = existsSync(k.file) ? await readFile(k.file, 'utf8') : ''
    await appendFile(k.file, (was && !was.endsWith('\n') ? '\n' : '') + k.lines, { mode: 0o600 })
  }
  return target.raw ? withDraft(alias, target.raw, go) : go()
}
// stdout; a failure throws ssh's last stderr line with the whole stderr as detail. missing: exit 127 (no such
// command) is "", not a failure.
async function sh(argv: string[], timeoutMs: number, missing = false, signal?: AbortSignal) {
  const { code, stdout, stderr } = await runFile(argv, { timeoutMs, signal })
  if (code === 0) return stdout.trim()
  if (missing && code === 127) return ''
  const why =
    stderr
      .split('\n')
      .map((l) => l.trim())
      .findLast(Boolean) ?? (code === null ? `no answer in ${Math.round(timeoutMs / 1000)} s` : `exit ${code}`)
  throw Object.assign(new Error(why.replace(/^ssh: /, '')), {
    detail: [`$ ${argv.join(' ')}`, stderr.trim()].filter(Boolean).join('\n'),
  })
}

export type SshKey = { path: string; agent: boolean }
// An OpenSSH private key's public half, as base64 (a .pub line's second field): the file keeps it unencrypted, after
// the magic, cipher, kdf and kdf options, and the key count. null: no such file (PEM, damaged).
function opensshPublic(text: string) {
  const b = Buffer.from(text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64'),
    magic = 'openssh-key-v1\0'
  if (b.subarray(0, magic.length).toString('latin1') !== magic) return null
  let at = magic.length
  const str = () => {
    if (at + 4 > b.length) return null
    const n = b.readUInt32BE(at),
      v = b.subarray(at + 4, at + 4 + n)
    at += 4 + n
    return v.length === n ? v : null
  }
  if (!str() || !str() || !str() || at + 4 > b.length) return null
  at += 4 // the key count
  return str()?.toString('base64') || null
}
// The key menu's private keys: ~/.ssh's files a PEM/OpenSSH private key header opens, as ~/.ssh/<name>. agent: its
// public key is one `ssh-add -L` lists; read from its .pub, else the OpenSSH file itself, else (an unencrypted PEM)
// `ssh-keygen -y` with an empty passphrase, which fails rather than asks. An encrypted PEM key hides its public half
// too, but ssh-add names it by the path it was loaded from (PEM has no comment): that path in a listed key's comment.
// ponytail: a key loaded by a relative path (`ssh-add k`) has that alone and goes unmarked.
export async function sshKeys(): Promise<SshKey[]> {
  const dir = join(homedir(), '.ssh')
  // each listed key's base64 and its comment
  const loaded = runFile(['ssh-add', '-L'], { timeoutMs: 5_000 }).then(
    (r) =>
      new Set(
        r.code === 0
          ? r.stdout
              .split('\n')
              .flatMap((l) => {
                const [, key, ...comment] = l.trim().split(/\s+/)
                return [key, comment.join(' ')]
              })
              .filter(Boolean)
          : [],
      ),
    () => new Set<string>(),
  )
  const names = await readdir(dir).catch(() => [] as string[])
  const keys = await Promise.all(
    names.sort().map(async (n) => {
      const p = join(dir, n)
      const s = await stat(p).catch(() => null)
      const text = s?.isFile() && s.size <= 64 << 10 ? await readFile(p, 'utf8').catch(() => '') : ''
      if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return []
      const pub =
        (await readFile(`${p}.pub`, 'utf8').catch(() => '')).split(/\s+/)[1]
        || opensshPublic(text)
        || (await runFile(['ssh-keygen', '-y', '-P', '', '-f', p], { timeoutMs: 5_000 }).then(
          (r) => (r.code === 0 ? r.stdout.split(/\s+/)[1] : ''),
          () => '',
        ))
      const l = await loaded
      return [{ path: `~/.ssh/${n}`, agent: (!!pub && l.has(pub)) || l.has(p) || l.has(`~/.ssh/${n}`) }]
    }),
  )
  return keys.flat()
}
