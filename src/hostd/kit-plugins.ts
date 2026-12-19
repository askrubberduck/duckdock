// A kit's [[plugins]] on this host, through their agents' CLIs (hostd/marketplaces.ts says which are there): the
// marketplace added first when the CLI lacks it and the kit names a source, then plugin@marketplace (agy: the plugin's
// folder, from the marketplace's copy) installed.
import { AGENT_TRAITS, type AgentTraits } from '../agents.ts'
import type { Kit } from '../kit.ts'
import type { AgentKind, KitTool } from '../protocol.ts'
import type { KitEnv, KitSteps } from './kit-steps.ts'
import type { Marketplaces } from './marketplaces.ts'

export type KitPlugin = NonNullable<Kit['manifest']['plugins']>[number]
const toolOf = (p: KitPlugin, state: KitTool['state']): KitTool => ({
  kind: 'plugin',
  name: `${p.name}@${p.marketplace}`,
  agent: p.agent,
  state,
})

export function createKitPlugins(o: {
  steps: KitSteps
  plugins: Pick<Marketplaces, 'cli' | 'present' | 'listed' | 'connected' | 'pluginDir' | 'refresh'>
  on: (a: AgentKind) => boolean // the agent is on for this host (agentOn): its plugins go
}) {
  const { say, tool } = o.steps
  const there = (p: KitPlugin) => o.plugins.present(p.agent, p.name, p.marketplace)
  async function install(name: string, p: KitPlugin, env: KitEnv, retry: ReadonlySet<string>) {
    const x = toolOf(p, 'running'),
      cli = o.plugins.cli(p.agent)
    if (!cli) return o.steps.pass(name, x)
    await o.plugins.listed(p.agent)
    const tr: NonNullable<AgentTraits['plugins']> = AGENT_TRAITS[p.agent].plugins!
    await tool(name, x, {
      there: () => there(p),
      retry,
      env,
      argv: [cli],
      go: async (step, a) => {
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
        return ok
      },
    })
  }
  return {
    of: (kit: Kit) => (kit.manifest.plugins ?? []).filter((p) => o.on(p.agent)),
    // its agent's CLI not here: missing, and no run installs it (the clients say it needs that CLI)
    state: (p: KitPlugin) => toolOf(p, there(p) ? 'ok' : 'missing'),
    cli: (a: AgentKind) => !!o.plugins.cli(a),
    refresh: async (list: readonly KitPlugin[]) => {
      for (const a of new Set(list.map((p) => p.agent))) await o.plugins.refresh(a)
    },
    install: async (name: string, list: readonly KitPlugin[], env: KitEnv, retry: ReadonlySet<string>) => {
      for (const p of list) await install(name, p, env, retry)
    },
  }
}
