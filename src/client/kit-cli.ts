// `duckdock kit`: the kit library on the kits' source (kit.* in protocol.ts), to edit a kit in a shell. open unpacks a
// kit into a folder here; pack builds one from a folder and puts it in the library; import puts a .ddkit file there.
// Neither approves anything.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { KIT_AGENTS } from '../agents.ts'
import { encodeKit, filesOf, kitOf, readKit, shortVersion } from '../kit.ts'
import type { GroupId, HostGroups, LibraryKit, Method, Params } from '../protocol.ts'
import { download, uploaded } from './attach.ts'
import { groupList, groupsWord, kitSlug, kitSource, reviewText } from './kit-look.ts'
import { hostNames } from './prefs.ts'

const USAGE = `usage: duckdock kit ls
       duckdock kit open <name> [dir]
       duckdock kit pack <dir> [--groups <group>,…|none]
       duckdock kit import <file.ddkit> [--groups <group>,…|none]
       duckdock kit approve <name>
       duckdock kit export <name> [file.ddkit]
       duckdock kit capture <name> --from <host> [--agent claude|codex|opencode]   every skill, agent and command
       duckdock kit use <name> <group>,…|none
       duckdock kit rm <name>`
const fail = (m = USAGE): never => (console.error(m), process.exit(2))

// groups: the source's, for the names (null: not read)
const kitRow = (k: LibraryKit, g: HostGroups | null) =>
  [
    k.name,
    ...(k.title ? [k.title] : []),
    k.missing ? 'file gone' : shortVersion(k.version),
    k.groups.length
      ? `groups: ${groupsWord(g, k.groups)}`
      : k.kept
        ? 'kept where it is, assign it to groups'
        : 'in no group',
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
  const groupsFlag = flag('--groups')
  const [cmd, arg, out] = argv
  // The source is the hub, if one of the hosts is: each host asked, for at most a few seconds.
  const c = (await import('./conn.ts')).createClient(hostNames())
  const until = Date.now() + 8_000
  while (Date.now() < until && c.hosts().some((h) => !h.connected && !h.error)) await Bun.sleep(100)
  const KIT_SOURCE = kitSource(c.hosts()) ?? fail('a host names a hub that does not answer: the kits are on it')
  if (!c.hosts().find((h) => h.name === KIT_SOURCE)?.connected) fail(`the kits' source ${KIT_SOURCE} is not connected`)
  const call = <M extends Method>(m: M, p: Params<M>) => c.call(KIT_SOURCE, m, p).catch((e: Error) => fail(e.message))
  // the source's groups, read once by a command that shows or takes them; a source before 0.10.0 has none
  let read: Promise<HostGroups | null> | undefined
  const groups = () => (read ??= c.call(KIT_SOURCE, 'group.list', {}).catch(() => null))
  // group names or ids, comma-separated, to their ids (a name as stored, or as shown: main's in this language); none: no
  // group
  const idsOf = async (names: string): Promise<GroupId[]> => {
    if (names === 'none') return []
    const g = (await groups()) ?? fail(`the kits' source ${KIT_SOURCE} has no host groups: update it`)
    const all = groupList(g)
    return names.split(',').map((n) => {
      const x = n.trim()
      return (
        all.find((y) => y.id === x || y.name === x || g.groups[y.id]?.name === x)?.id
        ?? fail(`no group ${x}; groups: ${all.map((y) => y.name).join(', ')}`)
      )
    })
  }
  const put = async (bytes: Uint8Array, kind: 'pack' | 'import' = 'pack') => {
    const up = await uploaded(c.call.bind(c), KIT_SOURCE, {
      files: [{ name: 'kit', data: Buffer.from(bytes).toString('base64') }],
    })
    const ids = groupsFlag === undefined ? undefined : await idsOf(groupsFlag)
    const k = await call('kit.put', { token: up.files![0]!.token, from: kind, ...(ids && { groups: ids }) })
    for (const w of k.warnings ?? []) console.error(`looks like a key: ${w}; check the kit with its author`)
    console.log(kitRow(k, await groups()))
  }

  if (cmd === 'ls' && !arg) {
    const l = await call('kit.list', { groups: true })
    console.log(`library: ${l.dir} on ${KIT_SOURCE}`)
    const g = await groups()
    for (const k of l.kits) console.log(kitRow(k, g))
  } else if (cmd === 'approve' && arg && !out) {
    const r = await call('kit.review', { name: arg, items: true })
    const k = (await call('kit.list', { groups: true })).kits.find((x) => x.name === arg)
    console.log(`${arg}: ${r.from ? shortVersion(r.from.version) : '—'} -> ${shortVersion(r.to.version)}`)
    console.log(
      `for every host of the kit: ${k?.groups.length ? `groups ${groupsWord(await groups(), k.groups)}, new hosts too` : 'none yet'}`,
    )
    console.log(reviewText(r))
    if (!r.to.exec) fail(`${arg} needs no approval`)
    process.stdout.write(`approve ${shortVersion(r.to.version)}? [y/N] `)
    const answer = (
      await new Promise<string>(
        (res) => (process.stdin.once('data', (d) => res(String(d))), process.stdin.once('end', () => res(''))),
      )
    ).trim()
    if (answer !== 'y') fail('not approved')
    console.log(kitRow(await call('kit.approve', { name: arg, exec: r.to.exec }), await groups()))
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
    await call('kit.assign', { name: arg, groups: await idsOf(out) })
    console.log(`${arg}: ${out}`)
  } else if (cmd === 'rm' && arg && !out) {
    // kit.remove takes any name: a typo would read as removed
    if (!(await call('kit.list', { groups: true })).kits.some((k) => k.name === arg))
      fail(`no kit ${arg} in the library`)
    await call('kit.remove', { name: arg })
    console.log(`${arg}: removed`)
  } else fail()
  process.exit(0)
}
