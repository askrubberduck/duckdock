// A kit's [[plugins]] on this host, through their agents' CLIs (hostd/kits/marketplaces.ts says which are there): the
// marketplace added first when the CLI lacks it and the kit names a source, then plugin@marketplace (agy: the plugin's
// folder, from the marketplace's copy) installed. One that a kit installed (kit_plugins) is uninstalled once no kit here
// names it; one that was there before is the human's, and stays.
import type { Database } from 'bun:sqlite'

import { AGENT_TRAITS, type AgentTraits } from '../../agents.ts'
import type { Kit } from '../../kits/kit.ts'
import { type KitPlugin, kitPlugins } from '../../kits/setup-kit.ts'
import { userHome } from '../../node/proc.ts'
import type { AgentKind, KitTool } from '../../protocol.ts'
import { exec } from '../host-ops.ts'
import { table } from '../schema.ts'
import type { Marketplaces } from './marketplaces.ts'
import { type KitEnv, type KitSteps, PKG_MS } from './steps.ts'

const toolOf = (p: KitPlugin, state: KitTool['state']): KitTool => ({
  kind: 'plugin',
  name: `${p.name}@${p.marketplace}`,
  agent: p.agent,
  state,
})

type Row = Pick<KitPlugin, 'agent' | 'name' | 'marketplace'>
const pluginsOf = (a: AgentKind): NonNullable<AgentTraits['plugins']> => AGENT_TRAITS[a].plugins!

export function createKitPlugins(o: {
  raw: Database
  env: (secrets: string[]) => KitEnv
  lines: (extra: Record<string, string>) => [string, string][]
  steps: KitSteps
  plugins: Pick<Marketplaces, 'cli' | 'present' | 'listed' | 'connected' | 'pluginDir' | 'refresh'>
  on: (a: AgentKind) => boolean // the agent is on for this host (agentOn): its plugins go
}) {
  const { say, tool } = o.steps
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_plugins (
      agent TEXT NOT NULL,
      name TEXT NOT NULL,
      marketplace TEXT NOT NULL,
      PRIMARY KEY (agent, name, marketplace)
    )
  `,
  )
  const q = {
    all: o.raw.query<Row, []>('SELECT * FROM kit_plugins'),
    add: o.raw.query('INSERT OR IGNORE INTO kit_plugins (agent, name, marketplace) VALUES (?, ?, ?)'),
    del: o.raw.query('DELETE FROM kit_plugins WHERE agent = ? AND name = ? AND marketplace = ?'),
  }
  const there = (p: Row) => o.plugins.present(p.agent, p.name, p.marketplace)
  async function install(name: string, p: KitPlugin, env: KitEnv, retry: ReadonlySet<string>) {
    const x = toolOf(p, 'running'),
      cli = o.plugins.cli(p.agent)
    if (!cli) return o.steps.pass(name, x)
    await o.plugins.listed(p.agent)
    const tr = pluginsOf(p.agent)
    await tool(name, x, {
      there: () => there(p),
      retry,
      env,
      argv: [cli],
      go: async ({ step, a }) => {
        const had = there(p) // the human's, installed since the last run failed
        const run = (argv: string[]) => step([cli, ...argv.slice(1)], [cli, ...argv.slice(1)])
        const add = tr.add && p.source && !(await o.plugins.connected(p.agent)).some((m) => m.name === p.marketplace)
        let ok = !add || (await run([...tr.add!, p.source!]))
        if (ok) {
          const target = tr.dir
            ? await o.plugins.pluginDir(p.agent, p.marketplace, p.source, p.name).then(
                (d) => d.dir,
                (e: Error) => (say(name, `${e.message}\n`), (a.code = null)),
              )
            : x.name
          ok = !!target && (await run([...tr.install, target]))
        }
        await o.plugins.refresh(p.agent)
        if (!had && there(p)) q.add.run(p.agent, p.name, p.marketplace)
        return ok
      },
    })
  }
  return {
    of: (kit: Kit) => kitPlugins(kit.manifest).filter((p) => o.on(p.agent)),
    // its agent's CLI not here: missing, and no run installs it (the clients say it needs that CLI)
    state: (p: KitPlugin) => toolOf(p, there(p) ? 'ok' : 'missing'),
    cli: (a: AgentKind) => !!o.plugins.cli(a),
    refresh: async (list: readonly KitPlugin[]) => {
      for (const a of new Set(list.map((p) => p.agent))) await o.plugins.refresh(a)
    },
    install: async (name: string, list: readonly KitPlugin[], env: KitEnv, retry: ReadonlySet<string>) => {
      for (const p of list) await install(name, p, env, retry)
    },
    // The plugins a kit installed that wanted (every kit's here) no longer names: uninstalled. One whose agent's CLI is
    // not here, or whose removal failed (false), is tried again at the next sweep.
    sweep: async (wanted: readonly KitPlugin[], say: (s: string) => void) => {
      let ok = true
      for (const r of q.all.all()) {
        const tr = pluginsOf(r.agent)
        const same = (p: KitPlugin) =>
          p.agent === r.agent && p.name === r.name && (!!tr.dir || p.marketplace === r.marketplace)
        if (wanted.some(same)) continue
        await o.plugins.refresh(r.agent)
        const cli = o.plugins.cli(r.agent)
        if (!cli) continue // what it has is not known
        if (there(r)) {
          const env = o.env([])
          const argv = [cli, ...tr.uninstall.slice(1), tr.dir ? r.name : `${r.name}@${r.marketplace}`]
          const code = await exec(argv, {
            cwd: userHome(),
            env: env.env,
            ms: PKG_MS,
            say,
            lines: () => o.lines(env.secrets),
          })
          await o.plugins.refresh(r.agent)
          if (code !== 0 && there(r)) {
            ok = false
            continue
          }
        }
        q.del.run(r.agent, r.name, r.marketplace)
      }
      return ok
    },
  }
}
