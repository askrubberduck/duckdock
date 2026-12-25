// The setup items: the tools a kit installs by id (kit.toml's [tools] items), each with the way it is installed, its
// names by manager, what it needs and its default command lines. hostd installs them (hostd/kit-tools.ts); the editors
// and Prepare server's packages show the same catalog. Ids only: the app maps them to its copy. Zod- and node-free: the
// app bundles it.
import { AGENT_TRAITS } from '../agents.ts'
import { type Manager, npmArgv, pkgArgv } from '../install-argv.ts'
import { CODEGRAPH_NPM, GRAPHIFY_PKG, hasInstall, installCmd, quiet } from '../install-cmd.ts'
import type { KitManifest } from '../kit-schema.ts'
import { type AgentKind, ITEMS_FORMAT, type KitTools } from '../protocol.ts'
import { quoted } from '../shell-words.ts'

type Item<Id extends string = string> = {
  by: 'pkg' | 'npm' | 'script' | 'plugin' // how hostd installs it
  how: 'system' | 'home' | 'vendor' // where it lands, as the row shows it
  name?: string // the package's name (default: the id)
  cmd?: string | null // what shows it is there (default: the id); null: no command does
  alt?: string // cmd's other name: Debian's
  file?: string // what shows it is there, under ~
  deps?: readonly Id[] // pulled in with it
  needs?: Id // dropped without it
  pm?: Record<Exclude<Manager, 'brew'>, string> & { brew?: string } // names by manager, several apart by a space
  url?: readonly [url: string, shell: string, ...args: string[]] // a vendor's installer
  plugin?: { agent: AgentKind; name: string; marketplace: string; source: string } // installed with the kit's [[plugins]]
  go?: string // go install's module@version, into ~/.local/bin (~/go/bin is on no chat's PATH)
}
const ALL = (n: string) => ({ 'apt-get': n, dnf: n, yum: n, apk: n, pacman: n, zypper: n, brew: n })

export const SETUP_ITEMS = {
  git: { by: 'pkg', how: 'system' },
  sudo: { by: 'pkg', how: 'system' },
  curl: { by: 'pkg', how: 'system' },
  claude: { by: 'script', how: 'vendor', deps: ['curl'] },
  codex: { by: 'script', how: 'vendor', deps: ['curl'] },
  opencode: { by: 'script', how: 'vendor', deps: ['curl'] },
  antigravity: { by: 'script', how: 'vendor', cmd: 'agy', deps: ['curl'] },
  grok: { by: 'script', how: 'vendor', deps: ['curl'] },
  gh: { by: 'script', how: 'home', deps: ['curl'] },
  glab: { by: 'script', how: 'home', deps: ['curl'] },
  tmux: { by: 'pkg', how: 'system' },
  chrome: { by: 'script', how: 'system', cmd: 'google-chrome', deps: ['curl'] }, // there: hostd's toolPath says
  adb: {
    by: 'pkg',
    how: 'system',
    pm: { ...ALL('android-tools'), 'apt-get': 'adb', brew: 'android-platform-tools' },
  },
  iproute2: {
    by: 'pkg',
    how: 'system',
    cmd: 'ss',
    pm: {
      'apt-get': 'iproute2',
      dnf: 'iproute',
      yum: 'iproute',
      apk: 'iproute2',
      pacman: 'iproute2',
      zypper: 'iproute2',
    },
  },
  codegraph: { by: 'npm', how: 'home', name: CODEGRAPH_NPM, deps: ['nodejs', 'npm'] },
  graphify: { by: 'script', how: 'home', deps: ['uv'] },
  floorplan: {
    by: 'plugin',
    how: 'home',
    cmd: null,
    needs: 'claude',
    plugin: { agent: 'claude', name: 'floorplan', marketplace: 'floorplan', source: 'haydenschmitty/floorplan' },
  },
  nvm: {
    by: 'script',
    how: 'vendor',
    cmd: null, // a shell function
    file: '.nvm/nvm.sh',
    deps: ['curl'],
    url: ['https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh', 'bash'],
  },
  uv: { by: 'script', how: 'vendor', deps: ['curl'], url: ['https://astral.sh/uv/install.sh', 'sh'] },
  bun: { by: 'script', how: 'vendor', deps: ['curl', 'unzip'], url: ['https://bun.sh/install', 'bash'] },
  rustup: { by: 'script', how: 'vendor', deps: ['curl'], url: ['https://sh.rustup.rs', 'sh', '-y'] },
  go: { by: 'pkg', how: 'system', pm: { ...ALL('go'), 'apt-get': 'golang', dnf: 'golang', yum: 'golang' } },
  ripgrep: { by: 'pkg', how: 'system', cmd: 'rg' },
  fd: {
    by: 'pkg',
    how: 'system',
    alt: 'fdfind',
    pm: { ...ALL('fd'), 'apt-get': 'fd-find', dnf: 'fd-find', yum: 'fd-find' },
  },
  jq: { by: 'pkg', how: 'system' },
  fzf: { by: 'pkg', how: 'system' },
  bat: { by: 'pkg', how: 'system', alt: 'batcat' },
  htop: { by: 'pkg', how: 'system' },
  docker: { by: 'pkg', how: 'system', pm: { ...ALL('docker'), 'apt-get': 'docker.io', dnf: 'moby-engine' } },
  // runsc on PATH does not say that Docker knows it: it runs once, and uses a runsc that is there
  gvisor: { by: 'script', how: 'system', cmd: null, deps: ['curl', 'docker'] },
  'build-essential': {
    by: 'pkg',
    how: 'system',
    cmd: 'gcc',
    pm: {
      'apt-get': 'build-essential',
      dnf: 'gcc gcc-c++ make',
      yum: 'gcc gcc-c++ make',
      apk: 'build-base',
      pacman: 'base-devel',
      zypper: 'gcc gcc-c++ make',
    },
  },
  'pkg-config': {
    by: 'pkg',
    how: 'system',
    pm: {
      ...ALL('pkg-config'),
      dnf: 'pkgconf-pkg-config',
      yum: 'pkgconfig',
      apk: 'pkgconf',
      pacman: 'pkgconf',
      brew: 'pkgconf',
    },
  },
  nodejs: { by: 'pkg', how: 'system', cmd: 'node' },
  npm: { by: 'pkg', how: 'system' },
  unzip: { by: 'pkg', how: 'system' },
  'git-lfs': { by: 'pkg', how: 'system' },
  gitleaks: { by: 'script', how: 'home', deps: ['go'], go: 'github.com/zricethezav/gitleaks/v8@latest' },
  actionlint: { by: 'script', how: 'home', deps: ['go'], go: 'github.com/rhysd/actionlint/cmd/actionlint@latest' },
  rtk: {
    by: 'script',
    how: 'vendor',
    deps: ['curl'],
    url: ['https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh', 'sh'],
  },
  'agent-browser': { by: 'npm', how: 'home', deps: ['nodejs', 'npm'] },
  typescript: { by: 'npm', how: 'home', cmd: 'tsc', deps: ['nodejs', 'npm'] },
  'typescript-language-server': { by: 'npm', how: 'home', deps: ['nodejs', 'npm', 'typescript'] },
  gopls: { by: 'script', how: 'home', deps: ['go'], go: 'golang.org/x/tools/gopls@latest' },
  pyright: { by: 'npm', how: 'home', deps: ['nodejs', 'npm'] },
  pipx: { by: 'pkg', how: 'system', pm: { ...ALL('pipx'), pacman: 'python-pipx', zypper: 'python3-pipx' } },
} as const satisfies Record<string, Item>
export type SetupId = keyof typeof SETUP_ITEMS
export const setupItem = (i: SetupId): Item<SetupId> => SETUP_ITEMS[i] // and a dep that is no id fails here
const isSetupId = (s: string): s is SetupId => Object.hasOwn(SETUP_ITEMS, s)
const IDS = Object.keys(SETUP_ITEMS).filter(isSetupId)

// The rows by group. hostd is a row, not a kit item: the host gets it by its deploy. nodejs, npm and unzip are no row:
// they come only with what needs them.
export const SETUP_GROUPS = {
  req: ['hostd', 'git', 'sudo', 'curl'],
  agents: ['claude', 'codex', 'opencode', 'antigravity', 'grok'],
  dd: ['gh', 'glab', 'tmux', 'chrome', 'adb', 'iproute2', 'codegraph', 'graphify', 'floorplan'],
  rec: [
    'git-lfs',
    'gitleaks',
    'actionlint',
    'rtk',
    'agent-browser',
    'typescript',
    'typescript-language-server',
    'gopls',
    'pyright',
    'pipx',
  ],
  lang: ['nvm', 'uv', 'bun', 'rustup', 'go'],
  cli: ['ripgrep', 'fd', 'jq', 'fzf', 'bat', 'htop'],
  ctr: ['docker', 'gvisor'],
  build: ['build-essential', 'pkg-config'],
} as const satisfies Record<string, readonly (SetupId | 'hostd')[]>
// The library format that a kit with these takes (protocol/hub.ts): a hostd before 0.14.0 does not read such a kit.
const NEW_ITEMS = new Set<string>(['chrome', 'adb', 'glab', 'iproute2', 'gvisor'] satisfies SetupId[])
export const itemsNeed = (kits: readonly (Pick<KitManifest, 'tools'> | undefined)[]) =>
  kits.some((m) => m?.tools?.items?.some((i) => NEW_ITEMS.has(i))) ? ITEMS_FORMAT : undefined
// The recommended rows: they show a badge.
export const REC = new Set<string>(SETUP_GROUPS.rec)

// An item's command lines (kit.toml's [commands]): install in place of duckdock's, setup after it.
export type SetupCmd = { install?: string; setup?: string }
export type SetupCmds = Partial<Record<SetupId, SetupCmd>>

export type KitPlugin = NonNullable<KitManifest['plugins']>[number]
// A kit as its editor has it: items, the human's picks; commands, the lines of each as the editor resolved them
// (setupCmds); head and plugins go into kit.toml as they are.
export type SetupSelection = {
  items: readonly SetupId[]
  head?: Pick<KitManifest, 'title' | 'description' | 'agents'>
  plugins?: readonly KitPlugin[]
  commands?: SetupCmds
}

// What an install line may call: get, a vendor's installer ($1 its URL, $2 the shell it needs, then its arguments; a
// failed download runs nothing).
export const GET =
  'get() { u=$1; s=$2; shift 2; f=$(mktemp) || return 1; curl -fsSL "$u" -o "$f" && "$s" "$f" "$@"; r=$?; rm -f "$f"; return $r; }'
const line = (argv: readonly string[]) => argv.map(quoted).join(' ')

// An item's install as the editor shows it: a package by apt's name (the host's
// manager runs it otherwise, until the human changes it), npm's install, go's, a vendor's (get), or install-cmd.ts's installer. hostd
// runs the last three as they are.
export function installLine(i: SetupId): string {
  const x = setupItem(i)
  if (x.by === 'pkg')
    return pkgArgv('apt-get', x.pm?.['apt-get'] ?? x.name ?? i, { root: false, hidden: true }) // sudo -n: no password asked
      .map(line)
      .join(' && ')
  if (x.by === 'npm') return line(npmArgv(x.name ?? i))
  if (x.go) return `GOBIN=$HOME/.local/bin go install ${x.go}`
  // nvm's own check of where it goes: file's place, whatever the host's env says
  if (x.url) return `${x.file ? 'NVM_DIR= XDG_CONFIG_HOME= ' : ''}get ${line(x.url)}`
  // a skill there already (a kit's) stays: graphify's own would make it a conflict
  if (i === 'graphify')
    return line(
      quiet(
        ['sh', '-c', `${GRAPHIFY_PKG}; [ -e "$HOME/.claude/skills/graphify/SKILL.md" ] || exec graphify install`],
        true,
      ),
    )
  if (!hasInstall(i)) throw new Error(`${i}: no installer`) // a script item names its go module or url, or is installable
  return line(installCmd(i, { hidden: true }))
}
// An item's setup after its install, made from the kit's agents ('': none): codegraph's and rtk's hooks for each agent
// they know. docker's is for any agents: on Linux a user that cannot reach docker joins its group (Alpine has addgroup,
// no usermod).
export function setupLine(i: SetupId, agents: readonly AgentKind[]): string {
  if (i === 'codegraph') {
    const to = agents.filter((a) => AGENT_TRAITS[a].setup)
    return to.length ? `codegraph install --yes --target ${to.join(',')}` : ''
  }
  if (i === 'rtk')
    return agents
      .flatMap((a) => {
        const r = AGENT_TRAITS[a].setup?.rtk
        return r === undefined ? [] : [`rtk init -g ${r} </dev/null`] // on a terminal it asks for telemetry's consent
      })
      .join('\n')
  if (i === 'docker')
    return '[ "$(uname -s)" != Linux ] || [ "$(id -u)" = 0 ] || docker info >/dev/null 2>&1 || case " $(id -nG "$(id -un)") " in *" docker "*) ;; *) sudo -n usermod -aG docker "$(id -un)" || sudo -n addgroup "$(id -un)" docker ;; esac'
  return ''
}
// A setup's commands, a line each, blank lines out.
export const setupLines = (s: string | undefined) =>
  (s ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

// A pick that a kit drops: its need not picked.
export const dropped = (i: SetupId, picked: ReadonlySet<SetupId>) => {
  const { needs } = setupItem(i)
  return !!needs && !picked.has(needs)
}

// picks with what they need: items, all of them, a dep or a need before its dependant; why, an item not picked: the
// items that pulled it in.
export function setupPlan(picks: readonly SetupId[]) {
  const picked = new Set(picks)
  const items: SetupId[] = [],
    why: Partial<Record<SetupId, SetupId[]>> = {}
  const visit = (i: SetupId) => {
    if (items.includes(i)) return
    const { deps = [], needs } = setupItem(i)
    ;[...deps, ...(needs ? [needs] : [])].forEach(visit)
    items.push(i)
  }
  IDS.filter((i) => picked.has(i) && !dropped(i, picked)).forEach(visit)
  for (const i of items) for (const d of setupItem(i).deps ?? []) if (!picked.has(d)) (why[d] ??= []).push(i)
  return { items, why }
}
// The system packages that host-prep.sh installs with the terminal's sudo (its pkg step): those of one name on each
// manager. git always, sudo when a part needs it.
export const isPrepPkg = (i: SetupId) => setupItem(i).by === 'pkg' && !setupItem(i).pm
export function prepPkgs(sel: { items: readonly SetupId[]; sudo?: boolean }) {
  const plan = setupPlan(['git', ...(sel.sudo ? (['sudo'] as const) : []), ...sel.items])
  return { ...plan, names: plan.items.filter(isPrepPkg).map((i) => setupItem(i).name ?? i) }
}

// A kit's plugins: its [[plugins]], and those its items are. One with an install of the human's runs that instead.
export function kitPlugins(m: Pick<KitManifest, 'tools' | 'plugins' | 'commands'>): KitPlugin[] {
  const own = m.plugins ?? []
  const more = setupPlan(m.tools?.items ?? []).items.flatMap((i) => {
    const p = setupItem(i).plugin
    return p && !m.commands?.[i]?.install ? [p] : []
  })
  const key = (p: KitPlugin) => `${p.agent} ${p.name}@${p.marketplace}`
  return [...own, ...more.filter((p) => !own.some((x) => key(x) === key(p)))]
}

// The items a library kit brings: its [tools] items, and those its other [tools] are, each kind by its own installer: a
// pkg an item that a system manager installs, by its package name or a manager's name for it (a name of several words:
// all of them); an npm an npm item by its name; a bin an item by its command. One that another pulls in is out,
// unless items names it.
export const setupIn = (tools: KitTools | undefined): SetupId[] => {
  const named = new Set(tools?.items)
  const pkg = new Set(tools?.pkg ?? []),
    npm = new Set(tools?.npm ?? []),
    bin = new Set(tools?.bin ?? [])
  const inPkg = (n: string) => n.split(' ').every((w) => pkg.has(w))
  const ids = IDS.filter((i) => {
    const x = setupItem(i),
      n = x.name ?? i,
      c = x.cmd === undefined ? i : x.cmd
    if (named.has(i)) return true
    if (x.by === 'pkg' && (inPkg(n) || Object.values(x.pm ?? {}).some(inPkg))) return true
    return (x.by === 'npm' && npm.has(n)) || (!!c && bin.has(c))
  })
  return ids.filter((i) => tools?.items?.includes(i) || !ids.some((x) => setupItem(x).deps?.includes(i)))
}
export function setupKit(sel: SetupSelection, name: string): KitManifest {
  const picked = new Set(sel.items)
  const items = IDS.filter((i) => picked.has(i) && !dropped(i, picked))
  const commands = Object.fromEntries(
    setupPlan(items).items.flatMap((i) => {
      const install = sel.commands?.[i]?.install?.trim(),
        setup = setupLines(sel.commands?.[i]?.setup).join('\n')
      return install || setup ? [[i, { ...(install && { install }), ...(setup && { setup }) }]] : []
    }),
  )
  return {
    name,
    ...sel.head,
    ...(items.length > 0 && { tools: { items } }),
    ...(sel.plugins?.length && { plugins: [...sel.plugins] }),
    ...(Object.keys(commands).length > 0 && { commands }),
  }
}

// The kit's [tools] and [commands] with the draft's items: a pkg or an npm that is an item goes into items; a bin of an
// item stays in its place while it is picked or needed (its sha256 is the human's); an entry of no item stays. items goes
// always, empty too: a hostd before 0.14.0 refuses a save without it.
export function toolsWith(was: KitManifest['tools'], items: SetupId[], name: string, commands: SetupCmds) {
  const plan = setupPlan(items).items
  const of = (k: 'pkg' | 'npm' | 'bin', e: { name: string }) => setupIn({ [k]: [e.name] })
  const pkg = (was?.pkg ?? []).filter((e) => !of('pkg', e).length),
    npm = (was?.npm ?? []).filter((e) => !of('npm', e).length),
    bin = (was?.bin ?? []).filter((e) => of('bin', e).every((i) => plan.includes(i) && !commands[i]?.install))
  // the bin is the item, unless the item has a setup or another needs it picked
  const needed = (i: SetupId) => !!commands[i]?.setup || items.some((x) => setupItem(x).needs === i)
  const byBin = new Set(bin.flatMap((e) => of('bin', e)).filter((i) => !needed(i)))
  const m = setupKit({ items: items.filter((i) => !byBin.has(i)), commands }, name)
  return {
    tools: {
      ...(pkg.length && { pkg }),
      ...(npm.length && { npm }),
      ...(bin.length && { bin }),
      items: m.tools?.items ?? [],
    },
    commands: m.commands ?? {},
  }
}
