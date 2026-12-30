// What a kit runs on this host once its files are placed (hostd/kits/kits.ts): its [tools] (kits/tools.ts: packages, npm's,
// setup items; kits/bins.ts: binaries), its plugins (kits/plugins.ts), and then its install.sh (kits/script.ts), which
// waits for the packages and the binaries alone; then the plugins whose agent's CLI install.sh brought. A tool present
// is not installed again. Commands, their log and the tools' states are kits/steps.ts's. A run is an op of the host's
// one queue (hostd/host-ops.ts): it waits behind an install, and a long npm or apt keeps the next apply waiting
// meanwhile.
import type { Database } from 'bun:sqlite'

import type { Kit } from '../../kits/kit.ts'
import type { KitPlugin } from '../../kits/setup-kit.ts'
import type { AgentKind, KitScript, KitTool } from '../../protocol.ts'
import type { Marketplaces } from '../marketplaces.ts'
import { createKitBins } from './bins.ts'
import { createKitPlugins } from './plugins.ts'
import { createKitScript } from './script.ts'
import { createKitSteps, type KitEnv, keyOf } from './steps.ts'
import { createKitTools } from './tools.ts'

export function createKitRun(o: {
  home: string
  raw: Database
  // The env a run gets (the host env, its kit's secrets resolved) and what to redact from its output.
  env: (secrets: string[]) => KitEnv
  lines: (extra: Record<string, string>) => [string, string][]
  redact: (s: string) => string // a stored text on its way out, by today's secrets
  changed: () => void
  plugins: Pick<Marketplaces, 'cli' | 'present' | 'listed' | 'connected' | 'pluginDir' | 'refresh'>
  on: (a: AgentKind) => boolean // the agent is on for this host (agentOn): its plugins go
}) {
  const steps = createKitSteps(o)
  const tools = createKitTools({
    ...o,
    steps,
    hasPlugin: (kit, n) => plugins.of(kit).some((p) => p.name === n && plugins.state(p).state === 'ok'),
  })
  const bins = createKitBins({ ...o, steps })
  const plugins = createKitPlugins({ ...o, steps })
  const script = createKitScript({ ...o, steps })
  const { alive, say } = steps

  const binsOf = (kit: Kit) => kit.manifest.tools?.bin ?? []
  // Each tool's state: what this hostd's runs keep of it over what is on the host (kits/steps.ts toolLook).
  const toolsOf = (name: string, kit: Kit): KitTool[] =>
    [
      ...tools.state(name, kit),
      ...binsOf(kit).map((b): KitTool => ({ kind: 'bin', name: b.name, state: bins.state(name, b) })),
      ...plugins.of(kit).map(plugins.state),
    ].map((x) => steps.look(name, x))
  // No run installs a plugin whose agent's CLI is not here.
  const noCli = (x: KitTool) => !!x.agent && !plugins.cli(x.agent)

  // Each tool not there waits for its turn, shown at once.
  function enqueue(name: string, all: KitTool[], retry: ReadonlySet<string>) {
    const wait = all.filter((x) => (x.state === 'missing' || retry.has(keyOf(x))) && !noCli(x))
    for (const x of wait)
      steps.mark(name, { kind: x.kind, name: x.name, ...(x.agent && { agent: x.agent }), state: 'queued' })
    if (wait.length) o.changed()
  }

  // retry: the tools the last run failed (keyOf), installed again even with a command there
  async function install(name: string, kit: Kit, env: KitEnv, retry: ReadonlySet<string>) {
    await plugins.refresh(plugins.of(kit))
    enqueue(name, toolsOf(name, kit), retry)
    await tools.named(name, kit, { env, retry })
    for (const b of binsOf(kit)) await bins.install(name, b)
    await tools.items(name, kit, { env, retry })
    await plugins.install(name, plugins.of(kit), env, retry)
    await tools.lateItems(name, kit, { env, retry })
    bins.sweep(name, binsOf(kit))
  }
  // After install.sh: the plugins the first pass left for want of their agent's CLI (left), where it is there now.
  async function latePlugins(
    name: string,
    left: ReturnType<typeof plugins.of>,
    env: KitEnv,
    retry: ReadonlySet<string>,
  ) {
    alive(name)
    const now = left.filter((p) => plugins.cli(p.agent))
    await plugins.refresh(now)
    enqueue(
      name,
      now.map((p) => steps.look(name, plugins.state(p))),
      retry,
    )
    await plugins.install(name, now, env, retry)
  }

  return {
    // Its tools, then its install.sh (force: it and the items' setups again, kit.rerun), then the plugins of the
    // agents it brought. True: its tools are there, npm's and the plugins too, and install.sh did not fail.
    run: async (name: string, kit: Kit, force = false) => {
      alive(name)
      const env = o.env(kit.manifest.secrets ?? [])
      // what install.sh may need and does not wait for: one that came in this run mends a failed one
      const npms = () => toolsOf(name, kit).filter((x) => x.kind === 'npm' || x.kind === 'item')
      if (force) tools.again(name)
      const lacked = new Set(npms().flatMap((x) => (x.state === 'ok' ? [] : [x.name])))
      const retry = steps.again(name)
      const cutBy = (e: unknown) => steps.cutBy(name, e)
      await install(name, kit, env, retry).catch(cutBy)
      // install.sh after its packages and binaries only: one that is not there yet holds it (the terminal's rerun runs
      // it then). An npm tool or a plugin holds nothing. install.sh can bring the plugin's agent (latePlugins); an
      // npm tool that failed needs a rerun.
      const wants = [
        ...toolsOf(name, kit).flatMap((x) =>
          (x.kind === 'pkg' || x.kind === 'bin') && x.state !== 'ok' ? [x.name] : [],
        ),
        ...tools.lacks(kit),
      ]
      const left = plugins.of(kit).filter((p) => !plugins.cli(p.agent))
      if (wants.length) say(name, `install.sh waits for ${wants.join(', ')}\n`)
      else if (
        await script.run(
          name,
          kit,
          force,
          npms().some((x) => x.state === 'ok' && lacked.has(x.name)),
        )
      )
        await latePlugins(name, left, env, retry)
          .then(() => tools.lateItems(name, kit, { env, retry }))
          .catch(cutBy)
      o.changed()
      // A plugin whose agent's CLI is not here fails no run: no run of this host installs it.
      return toolsOf(name, kit).every((x) => x.state === 'ok' || noCli(x)) && !script.failed(name)
    },
    // A drop's first step, before its turn in the queue: what the kit runs now stops, and nothing of it starts till
    // dropEnd, the drop's end, done or failed. A run queued before the drop does nothing.
    kill: steps.kill,
    dropEnd: steps.dropEnd,
    state: (name: string, kit: Kit): { tools: KitTool[]; script?: KitScript } => {
      const s = script.state(name, kit)
      return { tools: toolsOf(name, kit), ...(s && { script: s }) }
    },
    // The plugins no kit here names any more (wanted: those they name): uninstalled. kit: whose log takes it.
    sweep: (wanted: KitPlugin[], kit?: string) =>
      plugins.sweep(wanted, kit === undefined ? () => {} : (s) => say(kit, s)),
    answer: steps.answer,
    log: steps.log,
    drop(name: string) {
      bins.sweep(name, [])
      tools.drop(name)
      script.drop(name)
      steps.drop(name)
    },
  }
}
export type KitRun = ReturnType<typeof createKitRun>
