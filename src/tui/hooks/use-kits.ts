import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { KIT_AGENTS } from '../../agents.ts'
import { download, uploaded } from '../../client/attach.ts'
import { folderActs, useFolders } from '../../client/folders.ts'
import { captureHosts, dec, draftOf, saveDraft } from '../../client/kit-edit.ts'
import { kitSlug, kitSource } from '../../client/kit-look.ts'
import { kitActs, useKitReads } from '../../client/kit-reads.ts'
import { readKitLib } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { encodeKit, filesOf, kitOf, readKit } from '../../kit.ts'
import type { GroupId, LibraryKit } from '../../protocol.ts'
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
  folders: withFolders,
  suspended,
}: {
  call: Client['call']
  client: Client
  open: boolean
  folders: boolean // /groups: its folders too
  suspended: Away['suspended']
}) {
  const k = useKitReads(client, open),
    lib = k.lib ?? undefined,
    have = k.have
  const folders = useFolders(withFolders)
  const acts = kitActs(call),
    loadLib = acts.reread
  return {
    lib,
    have,
    groups: k.groups,
    group: k.group,
    // a group named (no id: a new one) or deleted (group.list's own: main refused)
    groupPut: (p: { id?: GroupId; name: string }) => call(src(), 'group.put', p).then(loadLib),
    groupDelete: (id: GroupId) => call(src(), 'group.delete', { id }).then(loadLib),
    folders,
    folderActs: folderActs(call),
    assign: acts.assign,
    remove: acts.remove,
    setDir: acts.setDir,
    fresh: acts.fresh,
    moves: k.moves,
    stop: acts.stop,
    review: (name: string) => call(src(), 'kit.review', { name, items: true }),
    approve: acts.approve,
    rerun: acts.rerun,
    answer: acts.answer,
    log: (host: string, name: string) => call(host, 'kit.log', { name }).then((r) => r.text),
    // A tool's install that wants an admin's password, in this terminal; then its tools are checked again.
    term: (host: string, name: string, argv: string[]) =>
      suspended(() => client.interactive(host, argv)).then(() => call(host, 'kit.rerun', { name })),
    resolve: acts.resolve,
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
      const install = show.files.some((f) => f.path === 'install.sh')
        ? dec((await call(src(), 'kit.file', { name: k.name, path: 'install.sh' })).data)
        : null
      const hosts = captureHosts(state.hosts)
      const read = hosts.includes('local') ? 'local' : (hosts[0] ?? '')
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
        { kit: k, show, d: draftOf(k, show, read, install), lib: lib?.kits ?? [] },
        {
          ...ui,
          hosts: () => captureHosts(state.hosts),
          capturable: (h, agent) => call(h, 'kit.capturable', { agent }),
          markets: (h, agent) => call(h, 'kit.marketplaces', { agent }).then((r) => r.marketplaces),
          market: (h, agent, name, source) =>
            call(h, 'kit.marketplace', { agent, ...(name && { name }), ...(source && { source }) }),
          show: (name) => call(src(), 'kit.show', { name }),
          file: (path) => call(src(), 'kit.file', { name: k.name, path }).then((r) => dec(r.data)),
          editor,
          save: (m) =>
            saveDraft(call, src(), m.kit, m.show, m.d).then(
              (r) => (ui.note(t(r ? 'tui.kits.edited' : 'tui.kits.unchanged', { name: k.title ?? k.name })), loadLib()),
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
        const there = (await readKitLib(call, src())).kits.find((k) => k.name === name)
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
