// "Prepare server › Installation": the picks as a kit. kit.toml's [tools] takes what each package manager knows by
// one name; install.sh takes the rest: a package whose name or command differs by manager (one table: pm), and the
// installers that are no package (agents, gh, graphify and floorplan from install-cmd.ts, the language managers' own
// scripts). kit-run.ts runs [tools] first, so a script's curl or unzip is there before install.sh. Ids only: the app
// maps them to its copy. Zod- and node-free: the app bundles it.
import { AGENT_TRAITS } from '../agents.ts'
import { type Manager, npmArgv, pkgArgv } from '../install-argv.ts'
import { CODEGRAPH_NPM, GRAPHIFY_PKG, installable, installCmd, LINUX_MANAGERS, PKG, quiet } from '../install-cmd.ts'
import type { KitManifest } from '../kit-schema.ts'
import type { AgentKind, KitTools } from '../protocol.ts'
import { quoted } from '../shell-words.ts'

type Item<Id extends string = string> = {
  by: 'pkg' | 'npm' | 'script' // how the kit installs it
  how: 'system' | 'home' | 'vendor' // where it lands, as the row shows it
  name?: string // the package's name (default: the id)
  cmd?: string | null // what shows it is there (default: the id); null: nothing does, its installer runs each time
  deps?: readonly Id[] // pulled in with it
  needs?: Id // dropped without it
  na?: true // no install on Linux
  pm?: Record<Exclude<Manager, 'brew'>, string> & { brew?: string } // names by manager: install.sh picks one
  url?: readonly [url: string, shell: string, ...args: string[]] // a vendor's installer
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
  antigravity: { by: 'script', how: 'vendor', na: true },
  grok: { by: 'script', how: 'vendor', deps: ['curl'] },
  gh: { by: 'script', how: 'home', deps: ['curl'] },
  tmux: { by: 'pkg', how: 'system' },
  codegraph: { by: 'npm', how: 'home', name: CODEGRAPH_NPM, deps: ['nodejs', 'npm'] },
  graphify: { by: 'script', how: 'home', deps: ['uv'] },
  floorplan: { by: 'script', how: 'home', cmd: null, needs: 'claude' }, // a Claude Code plugin, no command
  nvm: {
    by: 'script',
    how: 'vendor',
    cmd: null, // a shell function
    deps: ['curl'],
    url: ['https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh', 'bash'],
  },
  uv: { by: 'script', how: 'vendor', deps: ['curl'], url: ['https://astral.sh/uv/install.sh', 'sh'] },
  bun: { by: 'script', how: 'vendor', deps: ['curl', 'unzip'], url: ['https://bun.sh/install', 'bash'] },
  rustup: { by: 'script', how: 'vendor', deps: ['curl'], url: ['https://sh.rustup.rs', 'sh', '-y'] },
  go: { by: 'pkg', how: 'system', pm: { ...ALL('go'), 'apt-get': 'golang', dnf: 'golang', yum: 'golang' } },
  ripgrep: { by: 'pkg', how: 'system', cmd: 'rg' },
  // Debian's fd is fdfind and its bat is batcat: as [tools], their cmd would fail there and hold install.sh back.
  fd: { by: 'pkg', how: 'system', pm: { ...ALL('fd'), 'apt-get': 'fd-find', dnf: 'fd-find', yum: 'fd-find' } },
  jq: { by: 'pkg', how: 'system' },
  fzf: { by: 'pkg', how: 'system' },
  bat: { by: 'pkg', how: 'system', pm: ALL('bat') },
  htop: { by: 'pkg', how: 'system' },
  docker: { by: 'pkg', how: 'system', pm: { ...ALL('docker'), 'apt-get': 'docker.io', dnf: 'moby-engine' } },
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
const item = (i: SetupId): Item<SetupId> => SETUP_ITEMS[i] // and a dep that is no id fails here
// An item that install.sh installs, not [tools]: a script's, or a package named by manager.
export const inScript = (i: SetupId) => item(i).by === 'script' || !!item(i).pm

// The rows by group. hostd is a row, not a kit item: the host gets it by its deploy. nodejs, npm and unzip are no row:
// they come only with what needs them.
export const SETUP_GROUPS = {
  req: ['hostd', 'git', 'sudo', 'curl'],
  agents: ['claude', 'codex', 'opencode', 'antigravity', 'grok'],
  dd: ['gh', 'tmux', 'codegraph', 'graphify', 'floorplan'],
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
  ctr: ['docker'],
  build: ['build-essential', 'pkg-config'],
} as const satisfies Record<string, readonly (SetupId | 'hostd')[]>
// The recommended rows: they show a badge.
export const REC = new Set<string>(SETUP_GROUPS.rec)

// An item's command lines (kit.toml's [commands]): install in place of duckdock's, setup after all installs.
export type SetupCmd = { install?: string; setup?: string }
export type SetupCmds = Partial<Record<SetupId, SetupCmd>>

// items: the human's picks. commands: the lines of each, as the editor resolved them (setupCmds). sudo: the user or sudo part needs sudo on the host. lib: a library kit, git not
// required. head and plugins go into kit.toml as they are.
export type KitPlugin = NonNullable<KitManifest['plugins']>[number]
export type SetupSelection = {
  items: readonly SetupId[]
  sudo?: boolean
  lib?: boolean
  head?: Pick<KitManifest, 'title' | 'description' | 'agents'>
  plugins?: readonly KitPlugin[]
  commands?: SetupCmds
}
type SetupKit = {
  items: SetupId[] // what the kit installs, picks and what they pull in
  why: Partial<Record<SetupId, SetupId[]>> // an item not picked: the items that pulled it in
  manifest: KitManifest
  install: string | null // install.sh, null: kit.toml alone does it
}

// The manager that PKG (install-cmd.ts) will use, found in its order: install.sh picks that manager's names.
const MANAGER = `case $(uname -s) in Darwin) m=brew ;; *) m=; for x in ${LINUX_MANAGERS.join(' ')}; do command -v $x >/dev/null && { m=$x; break; }; done ;; esac`
// A vendor's installer: $1 its URL, $2 the shell it needs, then its arguments. A failed download runs nothing.
const GET =
  'get() { u=$1; s=$2; shift 2; f=$(mktemp) || return 1; curl -fsSL "$u" -o "$f" && "$s" "$f" "$@"; r=$?; rm -f "$f"; return $r; }'
const line = (argv: readonly string[]) => argv.map(quoted).join(' ')
const present = (i: SetupId) => {
  const c = item(i).cmd === undefined ? i : item(i).cmd
  return c ? `command -v ${c} >/dev/null || ` : ''
}

const MADE = '# duckdock setup kit'
// install.sh's line that sets KitScript.step (hostd/kit-run.ts reads it and keeps it out of the log).
const step = (i: SetupId | 'packages') => `echo "@@duckdock step ${i}"`
// An item that failed: its id once in the list that install.sh ends with, and a mark that hostd/kit-run.ts reads (the
// line before it is the cause) and keeps out of the log. The empty echo ends a line that the item left open.
const BAD =
  'bad() { fail=1; echo; echo "@@duckdock failed $1"; case ", $failed," in *", $1,"*) ;; *) failed="${failed:+$failed, }$1" ;; esac; }'

// An item's install as install.sh or [tools] runs it, the editor's default line: a package by apt's name (the host's
// manager runs it otherwise, until the human changes it), npm's install, go's, a vendor's (get, install.sh's own), or
// install-cmd.ts's installer.
export function installLine(i: SetupId): string {
  const x = item(i)
  if (x.by === 'pkg')
    return pkgArgv('apt-get', x.pm?.['apt-get'] ?? x.name ?? i, { root: false, hidden: true }) // sudo -n: no password asked
      .map(line)
      .join(' && ')
  if (x.by === 'npm') return line(npmArgv(x.name ?? i))
  if (x.go) return `GOBIN=$HOME/.local/bin go install ${x.go}`
  if (x.url) return `get ${line(x.url)}`
  // a skill there already (a kit's) stays: graphify's own would make it a conflict
  if (i === 'graphify')
    return line(
      quiet(
        ['sh', '-c', `${GRAPHIFY_PKG}; [ -e "$HOME/.claude/skills/graphify/SKILL.md" ] || exec graphify install`],
        true,
      ),
    )
  if (!installable(i)) throw new Error(`${i}: no installer`) // a script item names its go module or url, or is installable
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

// A pick that the kit drops: no install on Linux, or its need not picked.
export const dropped = (i: SetupId, picked: ReadonlySet<SetupId>) => {
  const { na, needs } = item(i)
  return !!na || (!!needs && !picked.has(needs))
}

// The items a library kit brings by its [tools], each kind by its own installer: a pkg an item that a system manager
// installs, by its package name or a manager's name for it (a name of several words: all of them); an npm an npm item
// by its name; a bin an item by its command. install.sh's installs: by its # installs line (setupKit's script).
export const setupIn = (tools: KitTools | undefined, install?: string | null): SetupId[] => {
  const sh = new Set(install?.match(/^# installs: (.*)$/m)?.[1]?.split(' ') ?? [])
  const pkg = new Set(tools?.pkg ?? []),
    npm = new Set(tools?.npm ?? []),
    bin = new Set(tools?.bin ?? [])
  const inPkg = (n: string) => n.split(' ').every((w) => pkg.has(w))
  return (Object.keys(SETUP_ITEMS) as SetupId[]).filter((i) => {
    const x = item(i),
      n = x.name ?? i,
      c = x.cmd === undefined ? i : x.cmd
    if (sh.has(i)) return true
    if (x.by === 'pkg' && (inPkg(n) || Object.values(x.pm ?? {}).some(inPkg))) return true
    return (x.by === 'npm' && npm.has(n)) || (!!c && bin.has(c))
  })
}

export function setupKit(sel: SetupSelection, name: string): SetupKit {
  const picked = new Set(sel.items)
  const on = new Set<SetupId>([...(sel.lib ? [] : (['git'] as const)), ...(sel.sudo ? (['sudo'] as const) : [])])
  for (const i of picked) if (!dropped(i, picked)) on.add(i)
  const why: SetupKit['why'] = {}
  for (const i of on)
    // a Set's loop visits what it adds: deps of deps too
    for (const d of item(i).deps ?? []) {
      if (!picked.has(d)) (why[d] ??= []).push(i)
      on.add(d)
    }
  const items = (Object.keys(SETUP_ITEMS) as SetupId[]).filter((i) => on.has(i))

  // a changed install leaves [tools] and the managers' one run: install.sh runs it alone
  const cmd = (i: SetupId) => sel.commands?.[i]
  const own = (i: SetupId) => !!cmd(i)?.install?.trim()
  const commands = Object.fromEntries(
    items.flatMap((i) => {
      const install = cmd(i)?.install?.trim(),
        setup = setupLines(cmd(i)?.setup).join('\n')
      return install || setup ? [[i, { ...(install && { install }), ...(setup && { setup }) }]] : []
    }),
  )
  const tool = (i: SetupId) => {
    const n = item(i).name ?? i,
      c = item(i).cmd ?? i
    return { name: n, ...(c !== n && { cmd: c }) }
  }
  const pkg = items.filter((i) => item(i).by === 'pkg' && !item(i).pm && !own(i)).map(tool)
  const npm = items.filter((i) => item(i).by === 'npm' && !own(i)).map(tool)
  const manifest: KitManifest = {
    name,
    ...sel.head,
    ...(pkg.length + npm.length > 0 && {
      tools: { ...(pkg.length > 0 && { pkg }), ...(npm.length > 0 && { npm }) },
    }),
    ...(sel.plugins?.length && { plugins: [...sel.plugins] }),
    ...(Object.keys(commands).length > 0 && { commands }),
  }

  // A dep's or a need's step before its dependant's (uv before graphify, claude before floorplan).
  const order: SetupId[] = []
  const visit = (i: SetupId) => {
    if (order.includes(i)) return
    const { deps = [], needs } = item(i)
    ;[...deps, ...(needs ? [needs] : [])].forEach(visit)
    order.push(i)
  }
  items.forEach(visit)
  // The packages first, in one run of the manager (one apt-get update), then the installers and the changed installs
  // in order, then the setups.
  const pms = order.filter((i) => item(i).pm && !own(i))
  const scripts = order.filter((i) => (!item(i).pm && item(i).by === 'script') || own(i))
  const setups = order.filter((i) => commands[i]?.setup)
  if (!pms.length && !scripts.length && !setups.length) return { items, why, manifest, install: null }
  const pkgLines = pms.flatMap((i) => {
    const by = Map.groupBy(Object.entries(item(i).pm!), ([, n]) => n)
    const arms = [...by].map(([n, ms]) => `${ms.map(([m]) => m).join('|')}) p=${quoted(n)} ;;`)
    return [
      `case $m in ${arms.join(' ')} *) p= ;; esac`,
      `${present(i)}if [ -n "$p" ]; then ps="$ps $p"; else echo "duckdock: no ${i} package for \${m:-this host}"; bad ${i}; fi`,
    ]
  })
  const scriptLines = scripts.flatMap((i) => [
    step(i),
    `${present(i)}{ ${commands[i]?.install ?? installLine(i)}\n} || bad ${i}`, // grouped: a present tool runs no part
  ])
  const setupSh = setups.flatMap((i) => [step(i), ...setupLines(commands[i]!.setup).map((l) => `${l} || bad ${i}`)])
  const install = [
    `${MADE}: what [tools] cannot install by one name on each host`,
    `# installs: ${[...pms, ...scripts].join(' ')}`, // setupIn reads them back
    'PATH=$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.opencode/bin:$PATH',
    'fail=0 failed=',
    BAD,
    ...(pms.length
      ? [
          step('packages'), // one run of the manager: one step
          MANAGER,
          'ps=',
          ...pkgLines,
          `pkg() { ${line(quiet(['sh', '-c', PKG(true), 'sh'], true))} "$1"; }`,
          // brew takes PKG's $p as one formula name: one call a name there
          'ok=1',
          '[ -z "$ps" ] || if [ "$m" = brew ]; then for x in $ps; do pkg "$x" || ok=0; done; else pkg "${ps# }" || ok=0; fi',
          // a failed run says no name: the items not there
          `[ $ok = 1 ] || { fail=1; ${pms.map((i) => `${present(i)}bad ${i}`).join('; ')}; [ -n "$failed" ] || bad packages; }`,
        ]
      : []),
    ...(scripts.some((i) => item(i).url) ? [GET] : []),
    ...scriptLines,
    ...setupSh,
    '[ -z "$failed" ] || echo "duckdock: failed: $failed"',
    'exit $fail',
    '',
  ].join('\n')
  return { items, why, manifest, install }
}

type Tool = { name: string }
// The kit's [tools] with the draft's items: an entry of no setup item stays, one whose items are all picked stays, the
// rest go; the picks no entry covers come as setupKit makes them.
// An item with its own install leaves [tools].
export function toolsWith(was: KitManifest['tools'], items: SetupId[], name: string, commands: SetupCmds) {
  const picked = new Set(items),
    covered = new Set<SetupId>()
  const keep = <E extends Tool>(k: 'pkg' | 'npm' | 'bin', l: E[] = []) =>
    l.filter((e) => {
      const ids = setupIn({ [k]: [e.name] })
      if (ids.some((i) => !picked.has(i) || commands[i]?.install)) return false
      ids.forEach((i) => covered.add(i))
      return true
    })
  const pkg = keep('pkg', was?.pkg),
    npm = keep('npm', was?.npm),
    bin = keep('bin', was?.bin)
  const sk = setupKit({ items, lib: true, commands }, name)
  const add = <E extends Tool>(k: 'pkg' | 'npm', l: E[], more: E[] = []) => [
    ...l,
    ...more.filter((e) => !setupIn({ [k]: [e.name] }).every((i) => covered.has(i))),
  ]
  const p = add('pkg', pkg, sk.manifest.tools?.pkg),
    n = add('npm', npm, sk.manifest.tools?.npm)
  const tools = { ...(p.length && { pkg: p }), ...(n.length && { npm: n }), ...(bin.length && { bin }) }
  return { tools, install: sk.install, commands: sk.manifest.commands ?? {} }
}
// An install.sh as setupKit writes it, not one written by hand.
export const madeInstall = (sh: string) => sh.startsWith(MADE)
