// A kit (.ddkit): a zstd tar of kit.toml, skills/<a>/…, agents/<a>.md, commands/<a>.md, helpers/<a>.md, instructions.md
// and install.sh.
// Read strictly at the boundary (readKit): regular files and dirs only, the allowed paths only, ENTRIES and BYTES at
// most. Its version is the sha256 of its canonical tar (paths sorted, mtime 0, owner 0, mode 0644 or 0755), so the
// same files make the same version whoever packs them.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

import { setupPlan } from './client/setup-kit.ts'
import { kitManifest, type KitManifest } from './kit-schema.ts'
import {
  HELPER_CHARS,
  type KitExec,
  type KitHelper,
  type KitParts,
  type KitShow,
  type KitTools,
  type Params,
} from './protocol.ts'
import { parse } from './settings-schema.ts'

export const KIT_LIMITS = { entries: 2000, bytes: 50 << 20, instructions: 64 << 10 }
type KitFile = { data: Uint8Array; x: boolean } // x: executable (0755)
export type KitFiles = Map<string, KitFile>
export type Kit = { manifest: KitManifest; files: KitFiles; version: string; exec: string }

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
const PART = /^[A-Za-z0-9][\w.-]{0,63}$/ // a skill's, agent's or command's name
const SEG = /^[\w@+.-]{1,100}$/ // a file name below a skill's dir

// Where a path may sit in a kit: an error naming it, or null.
function kitPathError(p: string): string | null {
  const bad = `${JSON.stringify(p)} has no place in a kit`
  if (p === 'kit.toml' || p === 'instructions.md' || p === 'install.sh') return null
  const s = p.split('/')
  if (s.some((x) => x === '.' || x === '..' || !SEG.test(x))) return bad
  if (s[0] === 'skills') return s.length >= 3 && PART.test(s[1]!) ? null : bad
  if (s[0] === 'agents' || s[0] === 'commands' || s[0] === 'helpers')
    return s.length === 2 && s[1]!.endsWith('.md') && PART.test(s[1]!.slice(0, -3)) ? null : bad
  return bad
}
// A dir entry: one a path above may need.
const dirOk = (d: string) =>
  ['skills', 'agents', 'commands', 'helpers'].includes(d)
  || (d.startsWith('skills/') && kitPathError(`${d}/x`) === null)

// ustar: a 512-byte header per file, its data padded to 512, two zero blocks at the end.
const BLOCK = 512
function header(path: string, size: number, x: boolean) {
  const h = new Uint8Array(BLOCK)
  const enc = new TextEncoder()
  let name = path,
    prefix = ''
  if (enc.encode(path).length > 100) {
    const cut = path.lastIndexOf('/', 155)
    if (cut < 1 || enc.encode(path.slice(cut + 1)).length > 100) throw new Error(`${path}: path too long for a kit`)
    prefix = path.slice(0, cut)
    name = path.slice(cut + 1)
  }
  const put = (s: string, at: number) => h.set(enc.encode(s), at)
  const oct = (n: number, width: number, at: number) => put(n.toString(8).padStart(width - 1, '0') + '\0', at)
  put(name, 0)
  oct(x ? 0o755 : 0o644, 8, 100)
  oct(0, 8, 108)
  oct(0, 8, 116)
  oct(size, 12, 124)
  oct(0, 12, 136)
  put('        ', 148)
  put('0', 156)
  put('ustar\0', 257)
  put('00', 263)
  put(prefix, 345)
  oct(
    h.reduce((a, b) => a + b, 0),
    7,
    148,
  )
  return h
}

// The canonical tar of files: what a version hashes and a .ddkit holds.
export function packTar(files: KitFiles): Uint8Array {
  const parts: Uint8Array[] = []
  for (const p of [...files.keys()].toSorted()) {
    const f = files.get(p)!
    parts.push(header(p, f.data.length, f.x), f.data, new Uint8Array((BLOCK - (f.data.length % BLOCK)) % BLOCK))
  }
  parts.push(new Uint8Array(BLOCK * 2))
  return Buffer.concat(parts)
}

const field = (h: Uint8Array, at: number, len: number) => {
  const b = h.subarray(at, at + len)
  const end = b.indexOf(0)
  return new TextDecoder('utf-8', { fatal: true }).decode(end < 0 ? b : b.subarray(0, end))
}
const octal = (h: Uint8Array, at: number, len: number, what: string) => {
  const s = field(h, at, len).trim()
  if (!/^[0-7]+$/.test(s)) throw new Error(`a kit's tar has a bad ${what}`)
  return parseInt(s, 8)
}

// A tar's files, refused whole on anything outside the contract.
export function unpackTar(tar: Uint8Array): KitFiles {
  const files: KitFiles = new Map()
  const seen = new Set<string>()
  let total = 0
  for (let at = 0; ;) {
    if (at + BLOCK > tar.length) throw new Error("a kit's tar ends early")
    const h = tar.subarray(at, at + BLOCK)
    if (h.every((b) => b === 0)) break
    let sum = 0
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!
    if (sum !== octal(h, 148, 8, 'checksum')) throw new Error("a kit's tar has a bad checksum")
    const type = String.fromCharCode(h[156]!)
    const prefix = field(h, 345, 155)
    let path = (prefix ? `${prefix}/` : '') + field(h, 0, 100)
    if (path.startsWith('./')) path = path.slice(2)
    const size = octal(h, 124, 12, 'size')
    if (++total > KIT_LIMITS.entries) throw new Error(`a kit holds at most ${KIT_LIMITS.entries} entries`)
    if (type === '5') {
      const d = path.replace(/\/$/, '')
      if (d && !dirOk(d)) throw new Error(`${JSON.stringify(path)} has no place in a kit`)
      at += BLOCK
      continue
    }
    if (type !== '0' && type !== '\0') throw new Error(`${JSON.stringify(path)}: a kit holds regular files only`)
    const err = kitPathError(path)
    if (err) throw new Error(err)
    // A case-insensitive disk (APFS) takes two of them as one file.
    if (seen.has(path.toLowerCase())) throw new Error(`${JSON.stringify(path)} is twice in the kit (letter case aside)`)
    seen.add(path.toLowerCase())
    const data = tar.subarray(at + BLOCK, at + BLOCK + size)
    if (data.length < size) throw new Error("a kit's tar ends early")
    files.set(path, { data: new Uint8Array(data), x: (octal(h, 100, 8, 'mode') & 0o111) !== 0 })
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK
  }
  if ([...files.values()].reduce((n, f) => n + f.data.length, 0) > KIT_LIMITS.bytes)
    throw new Error(`a kit holds at most ${KIT_LIMITS.bytes >> 20} MB`)
  return files
}

// A Markdown file's frontmatter (between its first two --- lines) names hooks: an agent's or a skill's hooks run
// commands by themselves (Claude Code), so they run what the kit holds as install.sh would.
export const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/
const HOOKS = /^hooks\s*:/m
const hasHooks = (f: KitFile) => {
  const m = FRONT.exec(new TextDecoder().decode(f.data))
  return !!m && HOOKS.test(m[1]!)
}
// What a version may run: install.sh, an MCP server or a frontmatter's hooks can start any file of the kit, so the
// whole version (the human's call, 2026-11-22: hooks count); [tools] and [[plugins]] alone run none of its files, so
// their hash, with the items' [commands] (a plugin's install runs its code as a tool's does); nothing: '' (no approval needed).
function execOf(m: KitManifest, files: KitFiles, version: string): string {
  if (files.has('install.sh') || Object.keys(m.mcp ?? {}).length) return version
  for (const [p, f] of files) if (p.endsWith('.md') && p !== 'instructions.md' && hasHooks(f)) return version
  const commands = m.commands && { commands: m.commands }
  if (m.plugins?.length) return sha(canonical({ tools: m.tools ?? {}, plugins: m.plugins, ...commands }))
  if (!m.tools || !Object.values(m.tools).some((l) => l?.length)) return ''
  return sha(canonical(commands ? { tools: m.tools, ...commands } : m.tools))
}
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .toSorted()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v)

// The helpers that a kit offers: each one's instruction, and its name from the frontmatter, else the file's. The rest of
// the frontmatter does nothing: a kit gives a helper no rights, no model and no memory.
export const kitHelpers = (files: KitFiles): Pick<KitHelper, 'file' | 'name' | 'prompt' | 'sha'>[] =>
  [...files].flatMap(([p, f]) => {
    const file = /^helpers\/(.+)\.md$/.exec(p)?.[1]
    if (!file) return []
    const text = new TextDecoder().decode(f.data),
      front = FRONT.exec(text),
      name = /^name[ \t]*:[ \t]*(.+)$/m
        .exec(front?.[1] ?? '')?.[1]
        ?.trim()
        .replace(/^(["'])(.*)\1$/, '$2')
        .slice(0, 100)
    const prompt = text.slice(front?.[0].length ?? 0).trim()
    return [{ file, name: name || file, prompt, sha: sha(prompt) }]
  })

function manifestOf(files: KitFiles): KitManifest {
  const toml = files.get('kit.toml')
  if (!toml) throw new Error('a kit needs kit.toml')
  let raw: unknown
  try {
    raw = Bun.TOML.parse(new TextDecoder().decode(toml.data))
  } catch (e) {
    throw new Error(`kit.toml: ${(e as Error).message}`)
  }
  return parse(kitManifest, raw, 'kit.toml')
}

// files as a kit: kit.toml parsed, each skill with its SKILL.md.
export function kitOf(files: KitFiles): Kit {
  for (const p of files.keys()) {
    const err = kitPathError(p) // every builder of a kit, not only a tar's reader
    if (err) throw new Error(err)
  }
  const manifest = manifestOf(files)
  if ((files.get('instructions.md')?.data.length ?? 0) > KIT_LIMITS.instructions)
    throw new Error(`instructions.md is over ${KIT_LIMITS.instructions >> 10} KB: every chat carries it`)
  for (const x of kitHelpers(files))
    if (!x.prompt || x.prompt.length > HELPER_CHARS)
      throw new Error(`helpers/${x.file}.md needs an instruction of 1 to ${HELPER_CHARS} characters`)
  const lower = new Set([...files.keys()].map((p) => p.toLowerCase()))
  for (const p of files.keys()) {
    if ([...lower].some((x) => x.startsWith(`${p.toLowerCase()}/`)))
      throw new Error(`${p} is a file and a folder in the kit`)
    const s = p.split('/')
    if (s[0] === 'skills' && !files.has(`skills/${s[1]}/SKILL.md`)) throw new Error(`skills/${s[1]} has no SKILL.md`)
  }
  const version = sha(packTar(files))
  return { manifest, files, version, exec: execOf(manifest, files, version) }
}

export const encodeKit = (files: KitFiles) => zstdCompressSync(packTar(files))
// A .ddkit's bytes as a kit; its tar may be at most BYTES and a little.
export function readKit(bytes: Uint8Array): Kit {
  let tar: Uint8Array
  try {
    tar = zstdDecompressSync(bytes, { maxOutputLength: KIT_LIMITS.bytes + (KIT_LIMITS.entries + 2) * 2 * BLOCK })
  } catch {
    throw new Error(`not a .ddkit (zstd), or over ${KIT_LIMITS.bytes >> 20} MB`)
  }
  return kitOf(unpackTar(tar))
}

// A folder's kit files (kit pack, kit.agent_save): what has a place in a kit, nothing else; a link is refused. check: the
// caller's own, of each file as opened, before it is read.
export function filesOf(dir: string, check?: (path: string, st: Stats) => void): KitFiles {
  const files: KitFiles = new Map()
  let bytes = 0
  const walk = (rel: string) => {
    for (const n of readdirSync(join(dir, rel)).toSorted()) {
      if (n.startsWith('.')) continue // .DS_Store, .git: an editor's, not the kit's
      const p = rel ? `${rel}/${n}` : n
      const st = lstatSync(join(dir, p))
      if (st.isSymbolicLink()) throw new Error(`${p} is a link: a kit holds regular files only`)
      if (st.isDirectory()) {
        if (dirOk(p)) walk(p)
      } else if (st.isFile() && kitPathError(p) === null) {
        // One fd for check and read: the path can't be swapped for a link, and a FIFO can't block us.
        const fd = openSync(join(dir, p), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const now = fstatSync(fd)
          if (!now.isFile()) throw new Error(`${p}: a kit holds regular files only`)
          check?.(p, now)
          bytes += now.size // before the read: a folder of any size stops here
          if (bytes > KIT_LIMITS.bytes || files.size >= KIT_LIMITS.entries)
            throw new Error(`a kit holds at most ${KIT_LIMITS.bytes >> 20} MB in ${KIT_LIMITS.entries} files`)
          const data = Buffer.alloc(now.size) // at most the size checked, if it grows meanwhile
          let at = 0
          for (let n = 1; n && at < data.length; at += n) n = readSync(fd, data, at, data.length - at, null)
          files.set(p, { data: data.subarray(0, at), x: (now.mode & 0o111) !== 0 })
        } finally {
          closeSync(fd)
        }
      }
    }
  }
  walk('')
  return files
}

// A skill's, agent's or command's name as a kit holds it (no / and no ..): what a capture may take.
export const partName = (n: string) => PART.test(n)
export const shortVersion = (v: string) => v.slice(0, 4)
export const sha256 = sha

// What a version may run, for its approval.
export const execView = (k: Kit): KitExec => ({
  version: k.version,
  exec: k.exec,
  pkg: k.manifest.tools?.pkg ?? [],
  npm: k.manifest.tools?.npm ?? [],
  bin: k.manifest.tools?.bin ?? [],
  install: k.files.has('install.sh') ? new TextDecoder().decode(k.files.get('install.sh')!.data) : null,
  mcp: k.manifest.mcp ?? {},
  plugins: k.manifest.plugins ?? [],
  items: setupPlan(k.manifest.tools?.items ?? []).items.map((i) => ({ name: i, ...k.manifest.commands?.[i] })),
})

// Its parts by count, as the library lists them (hostd's and the mock's): instructions by lines; null (its file gone) none.
export const kitParts = (k: Kit | null): KitParts => {
  const n = (top: string) => [...(k?.files.keys() ?? [])].filter((p) => p.startsWith(`${top}/`))
  const text = k?.files.get('instructions.md')
  return {
    skills: new Set(n('skills').map((p) => p.split('/')[1])).size,
    agents: n('agents').length,
    commands: n('commands').length,
    ...(n('helpers').length && { helpers: n('helpers').length }),
    instructions: text ? new TextDecoder().decode(text.data).trim().split('\n').length : 0,
  }
}

const toolName = (t: string | { name: string }) => (typeof t === 'string' ? t : t.name)
// Its [tools]' names by kind, as the library lists them (kit.list: hostd's and the mock's); a kind only with names.
export const kitTools = (m: KitManifest): KitTools | undefined => {
  const by: [string, string[]][] = Object.entries(m.tools ?? {}).flatMap(([k, l]) =>
    l?.length ? [[k, l.map(toolName)]] : [],
  )
  if (m.plugins?.length) by.push(['plugin', m.plugins.map((p) => `${p.name}@${p.marketplace}`)])
  return by.length ? Object.fromEntries(by) : undefined
}

// The setup items that an install.sh's text says it runs (its `echo "@@duckdock step <id>"` lines, KitScript.step), each
// once: an item's setup has a step line of its own. A comment's line says nothing.
export const scriptSteps = (sh: string) =>
  new Set(
    [...sh.replace(/(^|\s)#.*$/gm, '').matchAll(/@@duckdock step ([a-z0-9-]+)(?=["'\s\\;&|]|$)/g)].map((m) => m[1]!),
  )

// What looks like a key in a kit's text files: a known secret's value (the host's and the vault's), and the common key
// shapes. A heuristic: it finds what it knows, and a clean scan proves nothing.
const KEY_SHAPES: [string, RegExp][] = [
  ['sk-…', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['sk_live_…', /\b[sr]k_(live|test)_[A-Za-z0-9]{16,}/],
  ['AIza…', /\bAIza[0-9A-Za-z_-]{35}/],
  ['npm_…', /\bnpm_[A-Za-z0-9]{36}/],
  ['glpat-…', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['ghp_…', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['github_pat_…', /\bgithub_pat_[A-Za-z0-9_]{30,}/],
  ['xox…', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['AKIA…', /\bAKIA[0-9A-Z]{16}\b/],
  ['-----BEGIN', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
]
export function scanKit(files: KitFiles, values: string[] = []): string[] {
  const known = values.filter((v) => v.length >= 8)
  const out: string[] = []
  for (const [p, f] of files) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(f.data)
    text.split('\n').forEach((line, i) => {
      const shape = KEY_SHAPES.find(([, re]) => re.test(line))?.[0]
      const secret = known.some((v) => line.includes(v))
      if (shape || secret) out.push(`${p}:${i + 1} (${secret ? 'a stored secret' : shape})`)
    })
  }
  return out
}

// The kit under another name: its kit.toml's top-level name line replaced (an import beside one of the same name).
export function renamed(files: KitFiles, name: string): KitFiles {
  const toml = new TextDecoder().decode(files.get('kit.toml')!.data)
  const head = toml.search(/^\s*\[/m)
  const top = head < 0 ? toml : toml.slice(0, head)
  if (!/^\s*name\s*=/m.test(top)) throw new Error('kit.toml has no name line to replace')
  const next = top.replace(/^(\s*name\s*=\s*).*$/m, `$1${JSON.stringify(name)}`) + (head < 0 ? '' : toml.slice(head))
  return new Map([...files, ['kit.toml', { data: new TextEncoder().encode(next), x: false }]])
}

// kit.toml of a manifest (kit.capture, kit.edit). A string as JSON writes it: a TOML basic string.
const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k))
const tomlVal = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(tomlVal).join(', ')}]`
    : v && typeof v === 'object'
      ? `{ ${Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .map(([k, x]) => `${tomlKey(k)} = ${tomlVal(x)}`)
          .join(', ')} }`
      : JSON.stringify(v).replaceAll('\x7f', '\\u007f') // TOML refuses a raw DEL; JSON leaves it
export function manifestToml({ tools, mcp, plugins, commands, ...top }: KitManifest): string {
  const lines = (o: object) =>
    Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [`${tomlKey(k)} = ${tomlVal(v)}`]))
  return `${[
    ...lines(top),
    ...(tools ? ['', '[tools]', ...lines(tools)] : []),
    ...(plugins ?? []).flatMap((p) => ['', '[[plugins]]', ...lines(p)]),
    ...Object.entries(mcp ?? {}).flatMap(([n, d]) => ['', `[mcp.${tomlKey(n)}]`, ...lines(d)]),
    ...Object.entries(commands ?? {}).flatMap(([n, d]) => ['', `[commands.${tomlKey(n)}]`, ...lines(d)]),
  ].join('\n')}\n`
}

const secretsOf = (d: NonNullable<KitManifest['mcp']>[string]) =>
  Object.values(d.env ?? {}).map((v) => v.slice('${secret:'.length, -1))
// A kit path's part: a skill is its dir, the rest their files.
const partOf = (f: string) => (f.startsWith('skills/') ? f.split('/').slice(0, 2).join('/') : f)
// A kit edited (kit.edit), in this order: parts dropped; parts taken from a library kit (lib) or from a captured kit
// (merged, each whole, in order), each one replacing the kit's part of that name whole; files put (the human's text wins); kit.toml's
// fields set. An MCP server comes and goes with the secrets it names that nothing else in the kit names. kit.toml is
// written again only when its fields change: a hand-written one keeps its comments otherwise.
export function editKit(k: Kit, p: Params<'kit.edit'>, lib: (name: string) => Kit | null, merged: Kit[] = []): Kit {
  const files: KitFiles = new Map(k.files)
  const under = (path: string, f: string) => f === path || f.startsWith(`${path}/`)
  const cut = (path: string) => {
    for (const f of [...files.keys()]) if (under(path, f)) files.delete(f)
  }
  for (const d of p.drop ?? []) {
    if (d === 'kit.toml') throw new Error('kit.toml stays: change its fields instead')
    cut(d)
  }
  const takeFrom = (src: Kit, paths: string[], what: string) => {
    for (const path of paths) {
      const got = [...src.files].filter(([f]) => f !== 'kit.toml' && under(path, f))
      if (!got.length) throw new Error(`${what} has no ${path}`)
      cut(path)
      for (const [f, d] of got) files.set(f, d)
    }
  }
  const takes = (p.take ?? []).map((t) => {
    const src = lib(t.kit)
    if (!src) throw new Error(`no kit ${t.kit} in the library`)
    takeFrom(src, t.paths, t.kit)
    return [src.manifest, t.mcp ?? []] as const
  })
  for (const c of merged) {
    takeFrom(c, [...new Set([...c.files.keys()].filter((f) => f !== 'kit.toml').map(partOf))], 'the capture')
    takes.push([c.manifest, Object.keys(c.manifest.mcp ?? {})])
  }
  for (const f of p.put ?? []) files.set(f.path, { data: Buffer.from(f.data, 'base64'), x: f.x ?? false })
  const m = files.get('kit.toml') === k.files.get('kit.toml') ? structuredClone(k.manifest) : manifestOf(files)
  let touched = false
  // a server's secrets out, but those another server or a file of the kit names
  const unname = (d: NonNullable<KitManifest['mcp']>[string]) => {
    const text = [...files].filter(([f]) => f !== 'kit.toml').map(([, x]) => new TextDecoder().decode(x.data))
    const still = new Set(Object.values(m.mcp ?? {}).flatMap(secretsOf))
    m.secrets = m.secrets?.filter((s) => !secretsOf(d).includes(s) || still.has(s) || text.some((x) => x.includes(s)))
  }
  for (const [from, names] of takes)
    for (const n of names) {
      const d = from.mcp?.[n]
      if (!d) throw new Error(`no MCP server ${n} there`)
      const was = m.mcp?.[n]
      m.mcp = { ...m.mcp, [n]: d }
      if (was) unname(was)
      m.secrets = [...new Set([...(m.secrets ?? []), ...secretsOf(d)])]
      touched = true
    }
  for (const n of p.dropMcp ?? []) {
    const d = m.mcp?.[n]
    if (!d) throw new Error(`the kit has no MCP server ${n}`)
    delete m.mcp![n]
    unname(d)
    touched = true
  }
  if (m.mcp && !Object.keys(m.mcp).length) delete m.mcp
  if (m.secrets && !m.secrets.length) delete m.secrets
  for (const f of ['title', 'description'] as const) {
    const v = p[f]
    if (v === undefined) continue
    if (v) m[f] = v
    else delete m[f]
    touched = true
  }
  if (p.agents) ((m.agents = p.agents), (touched = true))
  // [[plugins]], [tools] and [commands] whole, as the editor sends them; an empty one goes
  if (p.plugins) {
    if (p.plugins.length) m.plugins = p.plugins
    else delete m.plugins
    touched = true
  }
  if (p.tools) {
    const { items, ...rest } = p.tools
    const now = { ...rest, ...(items?.length && { items }) }
    if (Object.values(now).some((l) => l?.length)) m.tools = now
    else delete m.tools
    touched = true
  }
  if (p.commands) {
    if (Object.keys(p.commands).length) m.commands = p.commands
    else delete m.commands
    touched = true
  }
  if (m.name !== k.manifest.name) throw new Error(`a kit keeps its name (${k.manifest.name}): its file is named so`)
  if (touched) files.set('kit.toml', { data: new TextEncoder().encode(manifestToml(m)), x: false })
  let bytes = 0
  for (const f of files.values()) bytes += f.data.length
  if (bytes > KIT_LIMITS.bytes || files.size > KIT_LIMITS.entries)
    throw new Error(`a kit holds at most ${KIT_LIMITS.bytes >> 20} MB in ${KIT_LIMITS.entries} files`)
  return kitOf(files)
}

// What the editor shows of a kit (kit.show): hostd's and the mock's.
export const showKit = (k: Kit): KitShow => ({
  version: k.version,
  files: [...k.files]
    .map(([path, f]) => ({ path, size: f.data.length }))
    .toSorted((a, b) => (a.path < b.path ? -1 : 1)),
  mcp: Object.keys(k.manifest.mcp ?? {}),
  tools: Object.values(k.manifest.tools ?? {}).flatMap((l) => (l ?? []).map(toolName)),
  manifest: {
    ...(k.manifest.tools && { tools: k.manifest.tools }),
    ...(k.manifest.plugins && { plugins: k.manifest.plugins }),
    ...(k.manifest.commands && { commands: k.manifest.commands }),
  },
})
