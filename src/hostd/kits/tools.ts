// What a kit installs by a command on this host: its [tools] pkg through the host's manager, npm, and items
// (kits/setup-kit.ts), each item by its own way, or by the human's line, and then its setup (kit.toml [commands]). A
// setup runs once per text (kit_setups); so does the install of an item that nothing on the host shows.
import type { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { MANAGERS, type Manager, npmArgv, pkgArgv, pkgTermArgv } from '../../install-argv.ts'
import { hasInstall, installCmd, SUDO_EXIT } from '../../install-cmd.ts'
import { type Kit, sha256 } from '../../kits/kit.ts'
import { GET, installLine, setupItem, type SetupId, setupLines, setupPlan } from '../../kits/setup-kit.ts'
import { quoted } from '../../lib/shell-words.ts'
import { userHome } from '../../node/proc.ts'
import type { KitTool } from '../../protocol.ts'
import { runPath, sys } from '../host-ops.ts'
import { table } from '../schema.ts'
import { toolPath } from '../tool-path.ts'
import { type KitEnv, type KitSteps, type KitTry, PKG_MS } from './steps.ts'

type Named = { name: string; cmd?: string }
type Run = { env: KitEnv; retry: ReadonlySet<string> }

// Where the vendors' installers put their commands, on no login's PATH till its next start.
const VENDOR = ['.cargo/bin', '.bun/bin', '.opencode/bin']
const itemPath = () => [runPath(), ...VENDOR.map((d) => join(userHome(), d))].join(':')
const has = (cmd: string, PATH = runPath()) => !!Bun.which(cmd, { PATH })
const manager = (): Manager | null =>
  (process.platform === 'darwin' ? (['brew'] as const) : MANAGERS).find((m) => sys(m)) ?? null
const root = () => process.getuid?.() === 0

export function createKitTools(o: {
  raw: Database
  steps: KitSteps
  hasPlugin: (kit: Kit, name: string) => boolean // a plugin of the kit, there by now
}) {
  const { say, tool } = o.steps
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_setups (
      kit TEXT NOT NULL,
      item TEXT NOT NULL,
      sha TEXT NOT NULL,
      PRIMARY KEY (kit, item)
    )
  `,
  )
  const q = {
    get: o.raw.query<{ sha: string }, [string, string]>('SELECT sha FROM kit_setups WHERE kit = ? AND item = ?'),
    set: o.raw.query('INSERT OR REPLACE INTO kit_setups (kit, item, sha) VALUES (?, ?, ?)'),
    drop: o.raw.query('DELETE FROM kit_setups WHERE kit = ?'),
  }

  // Packages through the host's manager: hidden, so sudo must need no password.
  const pkgs = (names: string[]) => {
    const m = manager()
    const term = m ? names.map((n) => pkgTermArgv(m, n)) : []
    return {
      argv: term.length > 1 ? ['sh', '-c', term.map((a) => a.map(quoted).join(' ')).join(' && ')] : (term[0] ?? []),
      go: async (name: string, env: KitEnv, { step, a }: KitTry) => {
        if (!m) return 'no package manager known here'
        if (m !== 'brew' && !root()) {
          if (!sys('sudo')) return 'installing it needs root, and there is no sudo here'
          if ((await o.steps.exec(name, ['sudo', '-n', 'true'], userHome(), env, PKG_MS)) !== 0) return !(a.pw = true)
        }
        let ok = true
        for (const n of names)
          for (const argv of pkgArgv(m, n, { root: root(), hidden: true })) ok = (await step(argv)) && ok
        return ok
      },
    }
  }
  const npms = (pkg: string) => {
    const bin = sys('npm') // by its path: the argv's sh finds ~/.local/bin first
    const argv = npmArgv(pkg, bin ?? undefined)
    return {
      argv,
      go: async (name: string, _env: KitEnv, { step, a }: KitTry) =>
        bin ? step(argv) : (say(name, 'no npm here\n'), (a.code = null), false),
    }
  }
  const byName = (kind: 'pkg' | 'npm', p: Named): KitTool => ({
    kind,
    name: p.name,
    state: has(p.cmd ?? p.name) ? 'ok' : 'missing',
  })

  // An item's line in sh, what an installer brought before it on PATH.
  const sh = (line: string) => [
    'sh',
    '-c',
    `PATH=$PATH:${VENDOR.map((d) => `$HOME/${d}`).join(':')}\n${/\bget /.test(line) ? `${GET}\n` : ''}${line}`,
  ]
  // What shows that the item is installed; null: nothing does.
  const onHost = (i: SetupId): boolean | null => {
    const x = setupItem(i)
    if (x.file) return existsSync(join(userHome(), x.file))
    if (x.cmd === null) return null
    if (i === 'chrome' || i === 'adb') return !!toolPath(i, itemPath())
    return [x.cmd ?? i, x.alt].some((c) => !!c && has(c, itemPath()))
  }
  const cmdsOf = (kit: Kit, i: SetupId) => ({
    own: kit.manifest.commands?.[i]?.install,
    setup: setupLines(kit.manifest.commands?.[i]?.setup),
  })
  // The sha of what runs once for it; null: nothing does.
  const onceOf = (kit: Kit, i: SetupId) => {
    const { own, setup } = cmdsOf(kit, i)
    return setup.length || onHost(i) === null
      ? sha256(new TextEncoder().encode([own ?? '', ...setup].join('\n')))
      : null
  }
  const done = (name: string, kit: Kit, i: SetupId) => {
    const sha = onceOf(kit, i)
    return sha === null || q.get.get(name, i)?.sha === sha
  }
  const itemState = (name: string, kit: Kit, i: SetupId): KitTool => ({
    kind: 'item',
    name: i,
    state: onHost(i) !== false && done(name, kit, i) ? 'ok' : 'missing',
  })
  // An item's install by the human's line, a manager, npm or its own installer.
  const wayOf = (i: SetupId, own: string | undefined) => {
    const x = setupItem(i)
    if (!own && x.by === 'pkg') {
      const m = manager(),
        names = x.pm ? m && x.pm[m] : (x.name ?? i)
      return names ? pkgs(names.split(' ')) : { argv: [], go: async () => `no ${i} package for ${m ?? 'this host'}` }
    }
    if (!own && x.by === 'npm') return npms(x.name ?? i)
    if (!own && x.by === 'plugin') return { argv: [], go: async () => true } // the kit's plugins brought it
    const argv = sh(own ?? installLine(i))
    return {
      argv: !own && hasInstall(i) ? installCmd(i) : argv,
      go: async (_name: string, _env: KitEnv, { step, a }: KitTry) => {
        const ok = await step(argv)
        if (!own && a.code === SUDO_EXIT) a.pw = true
        return ok
      },
    }
  }
  const broken = new Set<string>() // kit/item: its last install failed, so it runs again even with a command there
  async function item(name: string, kit: Kit, i: SetupId, { env, retry }: Run) {
    const { own, setup } = cmdsOf(kit, i),
      way = wayOf(i, own),
      key = `${name}/${i}`
    await tool(
      name,
      { kind: 'item', name: i, state: 'running' },
      {
        there: () => onHost(i) !== false && done(name, kit, i),
        retry,
        env,
        argv: way.argv,
        go: async (t) => {
          if (!onHost(i) || broken.has(key)) {
            const r = await way.go(name, env, t)
            // no password, no manager: nothing ran, so nothing is half done
            if (r === false && !t.a.pw) broken.add(key)
            if (r !== true) return r
            if (onHost(i) === false) return true
            broken.delete(key)
          }
          let ok = true
          for (const l of setup) ok = (await t.step(sh(l), sh(l))) && ok
          // a run in a terminal would leave no trace here: the setup would ask at each run
          if (t.a.pw) return 'its setup asks for an admin password: allow sudo without one here, or change the setup'
          const sha = onceOf(kit, i)
          if (ok && sha !== null) q.set.run(name, i, sha)
          return ok
        },
      },
    )
  }

  const tools = (kit: Kit) => kit.manifest.tools ?? {}
  // The kit's items with what they need, in order. A plugin's is a row only with a line of the human's, and its setup
  // only once the plugin is there: the plugin has its own.
  const itemsOf = (kit: Kit) =>
    setupPlan(tools(kit).items ?? []).items.filter((i) => {
      const { plugin } = setupItem(i),
        c = kit.manifest.commands?.[i]
      return !plugin || (!!c && (!!c.install || o.hasPlugin(kit, plugin.name)))
    })
  const late = (i: SetupId) => setupItem(i).by === 'plugin'
  return {
    state: (name: string, kit: Kit): KitTool[] => [
      ...(tools(kit).pkg ?? []).map((p) => byName('pkg', p)),
      ...(tools(kit).npm ?? []).map((p) => byName('npm', p)),
      ...itemsOf(kit).map((i) => itemState(name, kit, i)),
    ],
    named: async (name: string, kit: Kit, { env, retry }: Run) => {
      for (const kind of ['pkg', 'npm'] as const)
        for (const p of tools(kit)[kind] ?? []) {
          const way = kind === 'pkg' ? pkgs([p.name]) : npms(p.name)
          await tool(
            name,
            { kind, name: p.name, state: 'running' },
            { there: () => has(p.cmd ?? p.name), retry, env, argv: way.argv, go: (t) => way.go(name, env, t) },
          )
        }
    },
    items: async (name: string, kit: Kit, r: Run) => {
      for (const i of itemsOf(kit)) if (!late(i)) await item(name, kit, i, r)
    },
    // After the kit's plugins: the items that are one.
    lateItems: async (name: string, kit: Kit, r: Run) => {
      for (const i of itemsOf(kit)) if (late(i)) await item(name, kit, i, r)
    },
    // The packages among them that are not on the host, whatever their setups say: install.sh waits for them.
    lacks: (kit: Kit): string[] => itemsOf(kit).filter((i) => setupItem(i).by === 'pkg' && onHost(i) === false),
    again: (name: string) => void q.drop.run(name), // the setups run again
    drop: (name: string) => {
      q.drop.run(name)
      for (const k of broken) if (k.startsWith(`${name}/`)) broken.delete(k)
    },
  }
}
