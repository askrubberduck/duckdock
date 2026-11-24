import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../../agents.ts'
import { download, uploaded } from '../../client/attach.ts'
import { captureHosts, dec, draftOf, saveDraft } from '../../client/kit-edit.ts'
import { kitSlug, kitSource } from '../../client/kit-look.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { encodeKit, filesOf, kitOf, readKit } from '../../kit.ts'
import type { HostKit, KitConflict, LibraryKit, Result } from '../../protocol.ts'
import { type KitEditDeps, openKitEdit } from '../items/kit-edit.ts'
import { type Away } from './use-away.ts'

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
  suspended: Away['suspended']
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
    // The kit's editor (items/kit-edit.ts): a text in $EDITOR here, in a file of its name; the save one kit.edit.
    edit: async (k: LibraryKit, ui: Pick<KitEditDeps, 'note' | 'clock' | 'run' | 'setPop'>) => {
      const show = await call(src(), 'kit.show', { name: k.name })
      const editor = async (text: string, path: string) => {
        const dir = mkdtempSync(join(tmpdir(), `kit-${k.name}-`)),
          f = join(dir, path.split('/').pop()!)
        try {
          writeFileSync(f, text)
          const ed = ['sh', '-c', 'exec ${VISUAL:-${EDITOR:-vi}} "$1"', 'sh', f]
          let code = 0
          await suspended(
            async () => void (code = await Bun.spawn(ed, { stdio: ['inherit', 'inherit', 'inherit'] }).exited),
          )
          const v = readFileSync(f, 'utf8')
          return code !== 0 || v === text ? null : v // a non-zero exit (vim's :cq) keeps the text as it was
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      openKitEdit(
        { kit: k, show, d: draftOf(k), lib: lib?.kits ?? [] },
        {
          ...ui,
          hosts: () => captureHosts(state.hosts),
          capturable: (h, agent) => call(h, 'kit.capturable', { agent }),
          show: (name) => call(src(), 'kit.show', { name }),
          file: (path) => call(src(), 'kit.file', { name: k.name, path }).then((r) => dec(r.data)),
          editor,
          save: (m) =>
            saveDraft(call, src(), m.kit, m.show, m.d).then(
              () => (ui.note(t('tui.kits.edited', { name: k.title ?? k.name })), loadLib()),
            ),
        },
      )
    },
    // The kit in a folder here, a shell in it; on the shell's exit, the folder packed back (a key refuses it). A
    // folder that does not pack, or a kit changed meanwhile, keeps the folder: its path is in the error.
    editShell: async (name: string) => {
      const b = await call(src(), 'kit.get', { name, current: true })
      const kit = readKit(Buffer.concat(await download(call, src(), b.token)))
      const dir = mkdtempSync(join(tmpdir(), `kit-${name}-`))
      for (const [p, f] of kit.files) {
        mkdirSync(dirname(join(dir, p)), { recursive: true })
        writeFileSync(join(dir, p), f.data, { mode: f.x ? 0o755 : 0o644 })
      }
      await suspended(
        () => Bun.spawn([process.env.SHELL || 'sh'], { cwd: dir, stdio: ['inherit', 'inherit', 'inherit'] }).exited,
      )
      try {
        const files = filesOf(dir)
        const now = kitOf(files)
        if (now.version === kit.version) return (rmSync(dir, { recursive: true, force: true }), false)
        if (now.manifest.name !== name) throw new Error(`kit.toml's name must stay ${name}`)
        const there = (await call(src(), 'kit.list', {})).kits.find((k) => k.name === name)
        if (there?.version !== kit.version) throw new Error(`${name} changed in the library meanwhile`)
        const data = Buffer.from(encodeKit(files)).toString('base64')
        const up = await uploaded(call, src(), { files: [{ name: 'kit', data }] })
        await call(src(), 'kit.put', { token: up.files![0]!.token, from: 'pack' })
      } catch (e) {
        throw new Error(`${(e as Error).message}; your folder stays: ${dir}`)
      }
      rmSync(dir, { recursive: true, force: true })
      await loadLib()
      return true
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
