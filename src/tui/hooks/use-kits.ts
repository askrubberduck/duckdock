import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../../agents.ts'
import { download, uploaded } from '../../client/attach.ts'
import { kitSlug, kitSource } from '../../client/kit-look.ts'
import type { Client } from '../../client/types.ts'
import type { HostKit, KitConflict, LibraryKit, Result } from '../../protocol.ts'

// The kits' source; '' while it is not known: its calls fail, saying so.
const src = () => kitSource() ?? ''

// /kits while open: the library (kit.list) and each connected host's kits (kit.status), read again on a kits
// notification; its actions (the library's assign, import and remove, a host's resolve) read again after.
export function useKits({
  call,
  client,
  open,
  hosts,
  suspended,
}: {
  call: Client['call']
  client: Client
  open: boolean
  hosts: string[]
  suspended: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [lib, setLib] = useState<Result<'kit.list'>>()
  const [have, setHave] = useState<Record<string, HostKit[]>>({})
  const loadLib = () => call(src(), 'kit.list', {}).then(setLib, () => setLib(undefined))
  const loadHost = (h: string) =>
    call(h, 'kit.status', {}).then(
      (r) => setHave((m) => ({ ...m, [h]: r.kits })),
      () => {},
    )
  useEffect(() => {
    if (!open) return
    void loadLib()
    hosts.forEach((h) => void loadHost(h))
    return client.on((u) => {
      if (u.type !== 'kits') return
      if (u.library) u.host === src() && void loadLib()
      else void loadHost(u.host)
    })
  }, [open, hosts.join()])
  return {
    lib,
    have,
    assign: (name: string, hosts: LibraryKit['hosts']) => call(src(), 'kit.assign', { name, hosts }).then(loadLib),
    remove: (name: string) => call(src(), 'kit.remove', { name }).then(loadLib),
    fresh: () => call(src(), 'kit.pending', { from: null }).then(loadLib),
    review: (name: string) => call(src(), 'kit.review', { name }),
    approve: (name: string, exec: string) => call(src(), 'kit.approve', { name, exec }).then(loadLib),
    rerun: (host: string, name: string, script: boolean) =>
      call(host, 'kit.rerun', { name, script }).finally(() => loadHost(host)),
    log: (host: string, name: string) => call(host, 'kit.log', { name }).then((r) => r.text),
    // A tool's install that wants an admin's password, in this terminal; then its tools are checked again.
    term: (host: string, name: string, argv: string[]) =>
      suspended(() => client.interactive(host, argv)).then(() => call(host, 'kit.rerun', { name })),
    resolve: (host: string, name: string, c: KitConflict, take: 'take' | 'keep') =>
      call(host, 'kit.resolve', { name, path: c.path, take, disk: c.disk, kit: c.kit }).finally(() => loadHost(host)),
    // A .ddkit file on this machine into the library, on no host.
    importFile: async (path: string) => {
      const data = readFileSync(resolve(path.replace(/^~(?=\/)/, process.env.HOME ?? '~'))).toString('base64')
      const up = await uploaded(call, src(), { files: [{ name: 'kit', data }] })
      const k = await call(src(), 'kit.put', { token: up.files![0]!.token, from: 'import' })
      await loadLib()
      return k.warnings ?? []
    },
    // A kit's .ddkit into a file here; refused when something in it looks like a key.
    exportFile: async (name: string, path: string) => {
      const b = await call(src(), 'kit.get', { name, export: true })
      const to = resolve(path.replace(/^~(?=\/)/, process.env.HOME ?? '~'))
      writeFileSync(to, Buffer.concat(await download(call, src(), b.token)))
      return to
    },
    // "name [host] [agent]": every skill, agent and command of that agent there (local, claude), a new kit.
    capture: async (line: string) => {
      const [name, host = 'local', agent = 'claude'] = line.trim().split(/\s+/)
      const a = KIT_AGENTS.find((x) => x === agent)
      if (!name || !kitSlug(name) || !a) throw new Error(`name [host] [${KIT_AGENTS.join('|')}]`)
      const what = await call(host, 'kit.capturable', { agent: a })
      const b = await call(host, 'kit.capture', {
        agent: a,
        name: kitSlug(name),
        ...(kitSlug(name) !== name && { title: name }),
        skills: what.skills,
        subagents: what.agents,
        commands: what.commands,
        mcp: what.mcp,
      })
      const bytes = Buffer.concat(await download(call, host, b.token))
      const up = await uploaded(call, src(), { files: [{ name: 'kit', data: bytes.toString('base64') }] })
      await call(src(), 'kit.put', { token: up.files![0]!.token, from: 'pack' })
      await loadLib()
    },
  }
}
