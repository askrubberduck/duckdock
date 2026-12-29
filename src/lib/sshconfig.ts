// One ssh_config Host block as duckdock writes it (hosts.ts keeps them in its own ssh_config). Browser-safe: the app's
// host form (app/hosts/hostform.tsx) checks and edits the same text. duckdock's extras are comments ssh ignores:
// `#duckdock bin=/opt/dd/duckdock`.

// Aliases end up in ssh argv: no option-looking, blank or control-char names.
export const validAlias = (a: string) => a !== 'local' && /^[^-\s\p{Cc}][^\s\p{Cc}]*$/u.test(a)
export const DEFAULT_BIN = '~/.duckdock/bin/duckdock'
// `ssh://[user@]host[:port]` as an alias (name, else the host) and its Host block. The user and host go into the
// block as they are: plain names only, so no escape can add a line.
export function urlBlock(url: string, name?: string) {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error(`invalid URL ${url}`)
  }
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1')
  if (u.protocol !== 'ssh:' || !/^[\w.:-]+$/.test(host) || !/^[\w.-]*$/.test(u.username))
    throw new Error(`invalid ssh URL ${url}`)
  if (u.password || u.search || u.hash || (u.pathname && u.pathname !== '/'))
    throw new Error('an ssh URL takes a user, a host and a port only')
  const alias = name ?? host
  if (!validAlias(alias)) throw new Error(`invalid alias ${alias}`)
  const raw = [`Host ${alias}`, `  HostName ${host}`]
  if (u.username) raw.push(`  User ${u.username}`)
  if (u.port) raw.push(`  Port ${u.port}`)
  return { alias, raw: raw.join('\n') }
}
// A key file name under ~/.ssh that duckdock makes (Add host's new key).
export const validKeyFile = (n: string) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(n)
// The remote binary goes into a remote shell command unquoted: a plain path, ~ allowed.
const BIN = /^[\w~./@%+=:,-]+$/
const KV = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+|$)(.*)$/
const EXTRA = /^#duckdock\s+(\w+)=(.*)$/

// A line's keyword (lowercased) and value as ssh reads it (OpenSSH 10.5): a "#" after a space and outside quotes starts
// its trailing comment (kept apart), and one pair of double quotes comes off. Extras and comments have none.
export const kv = (line: string) => {
  const s = line.trim()
  const m = s && !s.startsWith('#') ? KV.exec(s) : null
  if (!m) return null
  const v = m[2]!
  let q = false,
    at = v.length
  for (let i = 0; i < v.length && at === v.length; i++) {
    if (v[i] === '"') q = !q
    else if (v[i] === '#' && !q && (i === 0 || /\s/.test(v[i - 1]!))) at = i
  }
  return {
    key: m[1]!.toLowerCase(),
    value: v
      .slice(0, at)
      .trim()
      .replace(/^"(.*)"$/, '$1'),
    comment: v.slice(at),
  }
}
export const extra = (raw: string, key: string) =>
  raw
    .split('\n')
    .map((l) => EXTRA.exec(l.trim()))
    .find((m) => m?.[1] === key)?.[2]!
    .trim() || undefined
export const aliasOf = (raw: string) => raw.split('\n').map(kv).find(Boolean)?.value ?? ''

type BlockError = {
  line: number
  code: 'control' | 'syntax' | 'first' | 'second' | 'pattern' | 'alias' | 'match' | 'value' | 'bin'
  key?: string
}
export const ERRORS: Record<BlockError['code'], string> = {
  control: 'control characters are not allowed',
  syntax: 'not a keyword and value',
  first: 'the block starts with Host <alias>, nothing before it',
  second: 'one Host per block',
  pattern: 'Host takes one alias, no patterns',
  alias: 'not a valid alias',
  match: 'Match blocks are not supported',
  value: 'needs a value',
  bin: 'the remote binary must be a plain path',
}
// The first thing that keeps raw from being one of duckdock's blocks: lines are 1-based.
export function blockError(raw: string): BlockError | null {
  let host = false
  for (const [i, l] of raw.split('\n').entries()) {
    const line = i + 1,
      s = l.trim()
    if (/\p{Cc}/u.test(l.replaceAll('\t', '').replace(/\r$/, ''))) return { line, code: 'control' }
    if (!s) continue
    if (!host && s.startsWith('#')) return { line, code: 'first' } // a file's comment there belongs to the block before
    const x = EXTRA.exec(s)
    if (x) {
      if (x[1] === 'bin' && x[2]!.trim() && !BIN.test(x[2]!.trim())) return { line, code: 'bin' }
      continue
    }
    if (s.startsWith('#')) continue
    const m = kv(s)
    if (!m) return { line, code: 'syntax' }
    if (m.key === 'host') {
      if (host) return { line, code: 'second' }
      host = true
      if (/[\s*?!,]/.test(m.value)) return { line, code: 'pattern' }
      if (!validAlias(m.value)) return { line, code: 'alias' }
    } else if (!host) return { line, code: 'first' }
    else if (m.key === 'match') return { line, code: 'match' }
    else if (!m.value) return { line, code: 'value', key: s.split(/[\s=]/)[0] }
  }
  return host ? null : { line: 1, code: 'first' }
}

// `ssh -G alias` output: what the alias resolves to. identity: a configured key, not the list of ssh's defaults
// (~/.ssh/id_<type>, one per key type) it gives without one.
export function resolved(out: string) {
  const g = new Map<string, string[]>()
  for (const l of out.split('\n')) {
    const i = l.indexOf(' ')
    if (i > 0) g.set(l.slice(0, i), [...(g.get(l.slice(0, i)) ?? []), l.slice(i + 1).trim()])
  }
  const one = (k: string) => g.get(k)?.[0]
  const jump = one('proxyjump'),
    ids = g.get('identityfile') ?? []
  return {
    user: one('user'),
    hostname: one('hostname'),
    port: Number(one('port') ?? 22),
    identity: ids.length === 1 ? ids[0] : ids.find((f) => !/^~\/\.ssh\/id_\w+$/.test(f)),
    jump: jump && jump !== 'none' ? jump : undefined,
  }
}
export type Resolved = ReturnType<typeof resolved>
