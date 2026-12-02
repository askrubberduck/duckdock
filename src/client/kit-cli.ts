// `duckdock kit`: the kit library on the kits' source (kit.* in protocol.ts), to edit a kit in a shell. open unpacks a
// kit into a folder here; pack builds one from a folder and puts it in the library; import puts a .ddkit file there.
// Neither approves anything.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { KIT_AGENTS } from '../agents.ts'
import { encodeKit, filesOf, kitOf, readKit, shortVersion } from '../kit.ts'
import type { KitHosts, LibraryKit, Method, Params } from '../protocol.ts'
import { download, uploaded } from './attach.ts'
import { kitSlug, kitSource, reviewText } from './kit-look.ts'
import { hostNames } from './prefs.ts'

const USAGE = `usage: duckdock kit ls
       duckdock kit open <name> [dir]
       duckdock kit pack <dir> [--hosts all|<host,host>]
       duckdock kit import <file.ddkit> [--hosts all|<host,host>]
       duckdock kit approve <name>
       duckdock kit export <name> [file.ddkit]
       duckdock kit capture <name> --from <host> [--agent claude|codex|opencode]   every skill, agent and command
       duckdock kit use <name> all|none|<host,host>
       duckdock kit rm <name>`
const fail = (m = USAGE): never => (console.error(m), process.exit(2))

export const kitRow = (k: LibraryKit) =>
  [
    k.name,
    ...(k.title ? [k.title] : []),
    k.missing ? 'file gone' : shortVersion(k.version),
    k.hosts === null ? 'on no host' : k.hosts === 'all' ? 'all hosts' : k.hosts.join(', '),
    ...(k.approve ? [`waits for approval (duckdock kit approve ${k.name})`] : []),
    ...(k.description ? [k.description] : []),
  ].join('\t')

export async function main(argv: string[]) {
  const flag = (f: string) => {
    const j = argv.indexOf(f)
    if (j < 0) return undefined
    const v = argv[j + 1] ?? fail()
    argv.splice(j, 2)
    return v
  }
  const from = flag('--from'),
    agentFlag = flag('--agent')
  const i = argv.indexOf('--hosts')
  let hosts: KitHosts | undefined
  if (i >= 0) {
    const v = argv[i + 1] ?? fail()
    hosts = v === 'all' ? 'all' : v.split(',').filter(Boolean)
    argv.splice(i, 2)
  }
  const [cmd, arg, out] = argv
  // The source is the hub, if one of the hosts is: each host asked, for at most a few seconds.
  const c = (await import('./conn.ts')).createClient(hostNames())
  const until = Date.now() + 8_000
  while (Date.now() < until && c.hosts().some((h) => !h.connected && !h.error)) await Bun.sleep(100)
  const KIT_SOURCE = kitSource(c.hosts()) ?? fail('a host names a hub that does not answer: the kits are on it')
  if (!c.hosts().find((h) => h.name === KIT_SOURCE)?.connected) fail(`the kits' source ${KIT_SOURCE} is not connected`)
  const call = <M extends Method>(m: M, p: Params<M>) => c.call(KIT_SOURCE, m, p).catch((e: Error) => fail(e.message))
  const put = async (bytes: Uint8Array, kind: 'pack' | 'import' = 'pack') => {
    const up = await uploaded(c.call.bind(c), KIT_SOURCE, {
      files: [{ name: 'kit', data: Buffer.from(bytes).toString('base64') }],
    })
    const k = await call('kit.put', { token: up.files![0]!.token, from: kind, ...(hosts && { hosts }) })
    for (const w of k.warnings ?? []) console.error(`looks like a key: ${w}; check the kit with its author`)
    console.log(kitRow(k))
  }

  if (cmd === 'ls' && !arg) {
    const l = await call('kit.list', {})
    console.log(`library: ${l.dir} on ${KIT_SOURCE}`)
    for (const k of l.kits) console.log(kitRow(k))
  } else if (cmd === 'approve' && arg && !out) {
    const r = await call('kit.review', { name: arg })
    const hostsOf = (await call('kit.list', {})).kits.find((k) => k.name === arg)?.hosts
    console.log(`${arg}: ${r.from ? shortVersion(r.from.version) : '—'} -> ${shortVersion(r.to.version)}`)
    console.log(
      `for every host of the kit: ${hostsOf === 'all' ? 'all hosts, new ones too' : (hostsOf ?? []).join(', ') || 'none yet'}`,
    )
    console.log(reviewText(r))
    if (!r.to.exec) fail(`${arg} runs nothing: no approval needed`)
    process.stdout.write(`approve ${shortVersion(r.to.version)}? [y/N] `)
    const answer = (
      await new Promise<string>(
        (res) => (process.stdin.once('data', (d) => res(String(d))), process.stdin.once('end', () => res(''))),
      )
    ).trim()
    if (answer !== 'y') fail('not approved')
    console.log(kitRow(await call('kit.approve', { name: arg, exec: r.to.exec })))
  } else if (cmd === 'open' && arg) {
    const dir = resolve(out ?? arg)
    if (existsSync(dir) && readdirSync(dir).length) fail(`${dir} is not empty`)
    const b = await call('kit.get', { name: arg, current: true })
    const kit = readKit(Buffer.concat(await download(c.call.bind(c), KIT_SOURCE, b.token)))
    for (const [p, f] of kit.files) {
      mkdirSync(dirname(join(dir, p)), { recursive: true })
      writeFileSync(join(dir, p), f.data, { mode: f.x ? 0o755 : 0o644 })
    }
    console.log(`${arg} ${shortVersion(kit.version)} in ${dir}; duckdock kit pack ${out ?? arg} puts it back`)
  } else if (cmd === 'pack' && arg && !out) {
    const files = filesOf(resolve(arg))
    kitOf(files) // its errors here, before a byte goes
    await put(encodeKit(files))
  } else if (cmd === 'import' && arg && !out) {
    const bytes = readFileSync(resolve(arg))
    readKit(bytes)
    await put(bytes, 'import')
  } else if (cmd === 'export' && arg) {
    const b = await call('kit.get', { name: arg, export: true })
    const to = resolve(out ?? `${arg}.ddkit`)
    writeFileSync(to, Buffer.concat(await download(c.call.bind(c), KIT_SOURCE, b.token)))
    console.log(`${arg} in ${to}`)
  } else if (cmd === 'capture' && arg && !out && from) {
    const agent =
      KIT_AGENTS.find((a) => a === (agentFlag ?? 'claude')) ?? fail(`--agent: one of ${KIT_AGENTS.join(', ')}`)
    const there = c.hosts().find((h) => h.name === from)
    if (!there?.connected) fail(`host ${from} is not connected`)
    const what = await c.call(from, 'kit.capturable', { agent }).catch((e: Error) => fail(e.message))
    const b = await c
      .call(from, 'kit.capture', {
        agent,
        name: kitSlug(arg) || fail(`${arg}: the file name needs a letter or a digit`),
        ...(kitSlug(arg) !== arg && { title: arg }),
        skills: what.skills,
        subagents: what.agents,
        commands: what.commands,
        mcp: what.mcp,
      })
      .catch((e: Error) => fail(e.message))
    const bytes = Buffer.concat(await download(c.call.bind(c), from, b.token))
    await put(bytes)
  } else if (cmd === 'use' && arg && out) {
    await call('kit.assign', { name: arg, hosts: out === 'all' ? 'all' : out === 'none' ? null : out.split(',') })
    console.log(`${arg}: ${out}`)
  } else if (cmd === 'rm' && arg && !out) {
    // kit.remove takes any name: a typo would read as removed
    if (!(await call('kit.list', {})).kits.some((k) => k.name === arg)) fail(`no kit ${arg} in the library`)
    await call('kit.remove', { name: arg })
    console.log(`${arg}: removed`)
  } else fail()
  process.exit(0)
}
