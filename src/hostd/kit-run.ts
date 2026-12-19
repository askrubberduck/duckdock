// What a kit runs on this host once its files are placed (hostd/kits.ts): its [tools] (packages by name through the
// host's manager, npm's, binaries: kit-bins.ts), its [[plugins]] (kit-plugins.ts), and then its install.sh
// (kit-script.ts), which waits for the packages and the binaries alone; then the plugins whose agent's CLI install.sh
// brought. A tool present (which cmd) is not installed again. Commands, their log and the tools' states are
// kit-steps.ts's. A run is an op of the host's one queue (hostd/host-ops.ts): it waits behind an install, and a long
// npm or apt keeps the next apply waiting meanwhile.
import type { Database } from 'bun:sqlite'

import { MANAGERS, type Manager, npmArgv, pkgArgv, pkgTermArgv } from '../install-argv.ts'
import type { Kit } from '../kit.ts'
import type { AgentKind, KitScript, KitTool } from '../protocol.ts'
import { runPath, sys } from './host-ops.ts'
import { createKitBins } from './kit-bins.ts'
import { createKitPlugins, type KitPlugin } from './kit-plugins.ts'
import { createKitScript } from './kit-script.ts'
import { createKitSteps, type KitEnv, keyOf, PKG_MS } from './kit-steps.ts'
import type { Marketplaces } from './marketplaces.ts'
import { userHome } from './proc.ts'

const has = (cmd: string) => !!Bun.which(cmd, { PATH: runPath() })
const manager = (): Manager | null =>
  (process.platform === 'darwin' ? (['brew'] as const) : MANAGERS).find((m) => sys(m)) ?? null
const root = () => process.getuid?.() === 0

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
  const bins = createKitBins({ ...o, steps })
  const plugins = createKitPlugins({ ...o, steps })
  const script = createKitScript({ ...o, steps })
  const { alive, say } = steps

  const tools = (kit: Kit) => kit.manifest.tools ?? {}
  // Each tool's state: what this hostd's runs keep of it over what is on the host (kit-steps.ts toolLook).
  function toolsOf(name: string, kit: Kit): KitTool[] {
    const t = tools(kit)
    const byCmd = (kind: 'pkg' | 'npm') =>
      (t[kind] ?? []).map((p): KitTool => ({ kind, name: p.name, state: has(p.cmd ?? p.name) ? 'ok' : 'missing' }))
    return [
      ...byCmd('pkg'),
      ...byCmd('npm'),
      ...(t.bin ?? []).map((b): KitTool => ({ kind: 'bin', name: b.name, state: bins.state(name, b) })),
      ...plugins.of(kit).map(plugins.state),
    ].map((x) => steps.look(name, x))
  }
  // No run installs a plugin whose agent's CLI is not here.
  const noCli = (x: KitTool) => !!x.agent && !plugins.cli(x.agent)

  // Each tool not there waits for its turn, shown at once.
  function enqueue(name: string, all: KitTool[], retry: ReadonlySet<string>) {
    const wait = all.filter((x) => (x.state === 'missing' || retry.has(keyOf(x))) && !noCli(x))
    for (const x of wait)
      steps.mark(name, { kind: x.kind, name: x.name, ...(x.agent && { agent: x.agent }), state: 'queued' })
    if (wait.length) o.changed()
  }

  // A package by name through the host's manager: hidden, so sudo must need no password.
  const pkg = (name: string, p: { name: string; cmd?: string }, env: KitEnv, retry: ReadonlySet<string>) => {
    const m = manager()
    return steps.tool(
      name,
      { kind: 'pkg', name: p.name, state: 'running' },
      {
        there: () => has(p.cmd ?? p.name),
        retry,
        env,
        argv: m ? pkgTermArgv(m, p.name) : [],
        go: async (step, a) => {
          if (!m) return 'no package manager known here'
          if (m !== 'brew' && !root()) {
            if (!sys('sudo')) return 'installing it needs root, and there is no sudo here'
            if ((await steps.exec(name, ['sudo', '-n', 'true'], userHome(), env, PKG_MS)) !== 0) return !(a.pw = true)
          }
          let ok = true
          for (const argv of pkgArgv(m, p.name, { root: root(), hidden: true })) ok = (await step(argv)) && ok
          return ok
        },
      },
    )
  }
  const npm = (name: string, p: { name: string; cmd?: string }, env: KitEnv, retry: ReadonlySet<string>) => {
    const bin = sys('npm') // by its path: the argv's sh finds ~/.local/bin first
    const argv = npmArgv(p.name, bin ?? undefined)
    return steps.tool(
      name,
      { kind: 'npm', name: p.name, state: 'running' },
      {
        there: () => has(p.cmd ?? p.name),
        retry,
        env,
        argv,
        go: async (step, a) => (bin ? step(argv) : (say(name, 'no npm here\n'), (a.code = null), false)),
      },
    )
  }

  // retry: the tools the last run failed (keyOf), installed again even with a command there
  async function install(name: string, kit: Kit, env: KitEnv, retry: ReadonlySet<string>) {
    const t = tools(kit)
    await plugins.refresh(plugins.of(kit))
    enqueue(name, toolsOf(name, kit), retry)
    for (const p of t.pkg ?? []) await pkg(name, p, env, retry)
    for (const p of t.npm ?? []) await npm(name, p, env, retry)
    for (const b of t.bin ?? []) await bins.install(name, b)
    await plugins.install(name, plugins.of(kit), env, retry)
    bins.sweep(name, t.bin ?? [])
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
    // Its tools, then its install.sh (force: again, kit.rerun), then the plugins of the agents it brought. True: its
    // tools are there, npm's and the plugins too, and install.sh did not fail.
    run: async (name: string, kit: Kit, force = false) => {
      alive(name)
      const env = o.env(kit.manifest.secrets ?? [])
      const npms = () => toolsOf(name, kit).filter((x) => x.kind === 'npm')
      const lacked = new Set(npms().flatMap((x) => (x.state === 'ok' ? [] : [x.name])))
      const retry = steps.again(name)
      const cutBy = (e: unknown) => steps.cutBy(name, e)
      await install(name, kit, env, retry).catch(cutBy)
      // install.sh after its packages and binaries only: one that is not there yet holds it (the terminal's rerun runs
      // it then). An npm tool or a plugin holds nothing. install.sh can bring the plugin's agent (latePlugins); an
      // npm tool that failed needs a rerun.
      const wants = toolsOf(name, kit).filter((x) => (x.kind === 'pkg' || x.kind === 'bin') && x.state !== 'ok')
      const left = plugins.of(kit).filter((p) => !plugins.cli(p.agent))
      if (wants.length) say(name, `install.sh waits for ${wants.map((x) => x.name).join(', ')}\n`)
      else if (
        await script.run(
          name,
          kit,
          force,
          npms().some((x) => x.state === 'ok' && lacked.has(x.name)),
        )
      )
        await latePlugins(name, left, env, retry).catch(cutBy)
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
      script.drop(name)
      steps.drop(name)
    },
  }
}
export type KitRun = ReturnType<typeof createKitRun>
