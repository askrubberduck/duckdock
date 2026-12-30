// Installing a missing tool on a host: one sh command per tool, run hidden (no prompt can wait, stdin closed) or in a
// terminal tab there (so sudo and installer prompts work). It finds the platform and package manager itself. Agents
// and gh go into the user's home without sudo; git and tmux need the package manager, and without sudo the user is
// told what to ask an admin for. Each script is one line with no "!": a csh login shell rejects newlines and expands
// "!". hostd runs the hidden ones (hostd/host-ops.ts), a client the terminal ones (client/installs/install.ts). Zod- and
// node-free: the app bundles it.
import { AGENT_TRAITS, isAgent } from './agents.ts'
import type { Manager } from './install-argv.ts'
import type { AcpId, AgentKind, DistTag, Tool, ToolStatus } from './protocol.ts'

// $1 the installer's URL, $2 its vendor, $3 the shell it needs, then env assignments: downloads it (curl, else wget)
// and runs it. The vendors' `curl … | sh`, but a failed download stops here instead of piping nothing into a shell
// that then succeeds.
// ponytail: HTTPS alone vouches for the script. A vendor publishes no checksum for its newest installer, and a pinned
// one would stop the updates (docs/security.md).
const RUN_URL = [
  'u=$1; who=$2; run=$3; shift 3',
  `command -v "$run" >/dev/null || { echo "duckdock: $who's installer needs $run"; exit 1; }`,
  `f=$(mktemp) || exit 1; trap 'rm -f "$f"' EXIT`,
  'if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }',
  'env "$@" "$run" "$f"',
].join('; ')

// A hidden run's exit when sudo wants a password: hostd's op stops at password, the client offers the terminal.
export const SUDO_EXIT = 77
// How a command runs: hidden (sudo -n, stdin closed), or in a terminal (the default).
export type Hidden = { hidden?: boolean }

// Linux's package managers in the order PKG tries them, each with its install of $p.
const LINUX_PKG = {
  'apt-get': 'apt-get -o DPkg::Lock::Timeout=300 update && apt-get -o DPkg::Lock::Timeout=300 install -y $p',
  dnf: 'dnf install -y $p',
  yum: 'yum install -y $p',
  apk: 'apk add $p',
  pacman: 'pacman -S --noconfirm $p',
  zypper: 'zypper install -y $p',
} as const satisfies Record<Exclude<Manager, 'brew'>, string>
// $1 the package. brew needs no sudo; macOS without it gets a note. An ssh terminal has no login PATH: brew's dirs.
// apt waits up to 5 min for another apt's dpkg lock (an unattended upgrade) instead of failing at once.
const PKG = (hidden?: boolean) =>
  [
    'p=$1; PATH=$PATH:/opt/homebrew/bin:/usr/local/bin',
    'if [ "$(uname -s)" = Darwin ]; then command -v brew >/dev/null && exec brew install "$p"; echo "duckdock: no Homebrew on this Mac. Install it (https://brew.sh, needs an admin account), then run: brew install $p"; exit 1; fi',
    `${Object.entries(LINUX_PKG)
      .map(([m, c], i) => `${i ? 'elif' : 'if'} command -v ${m} >/dev/null; then c="${c}"`)
      .join(
        '; ',
      )}; else echo "duckdock: no known package manager here. Ask your admin to install the package $p"; exit 1; fi`,
    '[ "$(id -u)" = 0 ] && exec sh -c "$c"',
    'command -v sudo >/dev/null || { echo "duckdock: installing $p needs root and there is no sudo here. Ask your admin to run: $c"; exit 1; }',
    ...(hidden
      ? [`sudo -n true 2>/dev/null || { echo "duckdock: installing $p needs an admin password"; exit ${SUDO_EXIT}; }`]
      : []),
    `echo "duckdock: ${hidden ? 'sudo -n' : 'sudo'} sh -c '$c'"`,
    `${hidden ? 'sudo -n' : 'sudo'} sh -c "$c" || { r=$?; echo "duckdock: that needs an admin. Ask yours to run: $c"; exit $r; }`,
  ].join('; ')

// $s: what a script puts before a command that needs root.
const asRoot = (what: string, hidden?: boolean) => [
  `if [ "$(id -u)" = 0 ]; then s=; else command -v sudo >/dev/null || { echo "duckdock: installing ${what} needs root and there is no sudo here"; exit 1; }; s=sudo; fi`,
  ...(hidden
    ? [
        `if [ -n "$s" ]; then sudo -n true 2>/dev/null || { echo "duckdock: installing ${what} needs an admin password"; exit ${SUDO_EXIT}; }; s="sudo -n"; fi`,
      ]
    : []),
]

// The screens' browser. Google's own package where it has one (.deb, .rpm): Ubuntu's chromium is a snap, whose sandbox
// does not start for hostd. Elsewhere the distribution's Chromium.
const CHROME = (hidden?: boolean) =>
  [
    'if [ "$(uname -s)" = Darwin ]; then PATH=$PATH:/opt/homebrew/bin:/usr/local/bin; command -v brew >/dev/null && exec brew install --cask google-chrome; echo "duckdock: no Homebrew on this Mac. Install Chrome from https://www.google.com/chrome"; exit 1; fi',
    'm=; for x in apt-get dnf yum; do command -v $x >/dev/null && { m=$x; break; }; done',
    `if [ -n "$m" ]; then ${[
      'set -e',
      'case $(uname -m) in x86_64|amd64) d=amd64; r=x86_64 ;; arm64|aarch64) d=arm64; r=aarch64 ;; *) echo "duckdock: no Chrome build for $(uname -m)"; exit 1 ;; esac',
      ...asRoot('Chrome', hidden),
      'command -v curl >/dev/null || { echo "duckdock: installing Chrome needs curl"; exit 1; }',
      'if [ $m = apt-get ]; then f=google-chrome-stable_current_$d.deb; else f=google-chrome-stable_current_$r.rpm; fi',
      't=$(mktemp -d); trap \'rm -rf "$t"\' EXIT; chmod 755 "$t"',
      'echo "duckdock: $f from dl.google.com"; curl -fsSL "https://dl.google.com/linux/direct/$f" -o "$t/$f"',
      'if [ $m = apt-get ]; then $s apt-get -o DPkg::Lock::Timeout=300 update; $s apt-get -o DPkg::Lock::Timeout=300 install -y "$t/$f"; else $s $m install -y "$t/$f"; fi',
      'exit 0',
    ].join('; ')}; fi`,
    'set -- chromium',
    PKG(hidden),
  ].join('; ')
// adb, by its package's name on each manager.
const ADB = (hidden?: boolean) =>
  [
    'if [ "$(uname -s)" = Darwin ]; then set -- android-platform-tools; elif command -v apt-get >/dev/null; then set -- adb; else set -- android-tools; fi',
    PKG(hidden),
  ].join('; ')

// GitHub's release archive into ~/.local/bin, checked against the release's checksums file. The distro packages are
// too old for `gh auth status --json` (Ubuntu 24.04 ships 2.45; it arrived in 2.81).
const GH = [
  'set -e',
  'command -v curl >/dev/null || { echo "duckdock: installing gh needs curl"; exit 1; }',
  'case $(uname -s) in Linux) o=linux; e=tar.gz ;; Darwin) o=macOS; e=zip ;; *) echo "duckdock: no gh build for $(uname -s)"; exit 1 ;; esac',
  'case $(uname -m) in x86_64|amd64) a=amd64 ;; arm64|aarch64) a=arm64 ;; i386|i686) a=386 ;; armv6*|armv7*) a=armv6 ;; *) echo "duckdock: no gh build for $(uname -m)"; exit 1 ;; esac',
  `v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest) || { echo "duckdock: could not reach github.com"; exit 1; }; v=\${v##*/v}`,
  `case $v in [0-9]*.[0-9]*) ;; *) echo "duckdock: could not find gh's latest release (got $v)"; exit 1 ;; esac`,
  'n=gh_${v}_${o}_${a}; u=https://github.com/cli/cli/releases/download/v$v; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; cd "$d"',
  'echo "duckdock: gh $v ($n.$e) into ~/.local/bin"',
  'curl -fsSLO "$u/$n.$e"; curl -fsSLO "$u/gh_${v}_checksums.txt"',
  'grep " $n.$e\\$" "gh_${v}_checksums.txt" > sum || { echo "duckdock: $n.$e is not in the release checksums"; exit 1; }',
  'if command -v sha256sum >/dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi',
  'if [ "$e" = zip ]; then unzip -q "$n.$e"; else tar xzf "$n.$e"; fi',
  'mkdir -p "$HOME/.local/bin"; cp "$n/bin/gh" "$HOME/.local/bin/gh"; "$HOME/.local/bin/gh" --version',
].join('; ')

// glab the same way: GitLab's release archive (bin/glab inside) and its checksums file, tar.gz on both OSes.
const GLAB = [
  'set -e',
  'command -v curl >/dev/null || { echo "duckdock: installing glab needs curl"; exit 1; }',
  'case $(uname -s) in Linux) o=linux ;; Darwin) o=darwin ;; *) echo "duckdock: no glab build for $(uname -s)"; exit 1 ;; esac',
  'case $(uname -m) in x86_64|amd64) a=amd64 ;; arm64|aarch64) a=arm64 ;; i386|i686) a=386 ;; armv6*|armv7*) a=armv6 ;; *) echo "duckdock: no glab build for $(uname -m)"; exit 1 ;; esac',
  `v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://gitlab.com/gitlab-org/cli/-/releases/permalink/latest) || { echo "duckdock: could not reach gitlab.com"; exit 1; }; v=\${v##*/v}`,
  `case $v in [0-9]*.[0-9]*) ;; *) echo "duckdock: could not find glab's latest release (got $v)"; exit 1 ;; esac`,
  'n=glab_${v}_${o}_${a}.tar.gz; u=https://gitlab.com/gitlab-org/cli/-/releases/v$v/downloads; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; cd "$d"',
  'echo "duckdock: glab $v ($n) into ~/.local/bin"',
  'curl -fsSLO "$u/$n"; curl -fsSLO "$u/checksums.txt"',
  'grep " $n\\$" checksums.txt > sum || { echo "duckdock: $n is not in the release checksums"; exit 1; }',
  'if command -v sha256sum >/dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi',
  'tar xzf "$n"; mkdir -p "$HOME/.local/bin"; cp bin/glab "$HOME/.local/bin/glab"; "$HOME/.local/bin/glab" --version',
].join('; ')

// Brew's dirs per OS, as in PKG: an ssh terminal has no login PATH.
export const BREW_PATH =
  'case $(uname -s) in Darwin) PATH=$PATH:/opt/homebrew/bin:/usr/local/bin ;; *) PATH=$PATH:/home/linuxbrew/.linuxbrew/bin ;; esac'
// With Homebrew on the host, brew installs it; else the vendor's way. Casks are macOS-only.
const viaBrew = (pkg: string, cask = false) =>
  [
    BREW_PATH,
    `if ${cask ? '[ "$(uname -s)" = Darwin ] && ' : ''}command -v brew >/dev/null; then exec brew install ${pkg}; fi`,
  ].join('; ')
// A hidden run's script reads nothing: stdin closed, so a prompt fails instead of waiting.
export const quiet = (argv: string[], hidden?: boolean) =>
  hidden ? argv.map((a, i) => (i === 2 ? `exec </dev/null; ${a}` : a)) : argv

// opencode's v2 installer puts it in ~/.opencode/bin, where its v1 installer did. Over a v1 it warns first: v2
// migrates opencode's data on its first start, and v1 can't open it after that.
const OPENCODE_V1 = `for o in opencode "$HOME/.opencode/bin/opencode"; do v=$("$o" --version 2>/dev/null) && break; done; case $v in 1.*|v1.*|"opencode 1."*|"opencode v1."*) echo "duckdock: this replaces opencode $v with v2. Once v2 has run, v1 can't open its sessions any more (v2 migrates them). If opencode --version still says 1.x afterwards, remove the old one (npm uninstall -g opencode-ai, or brew uninstall opencode)." ;; esac`

// npm's global installs go to ~/.local when its own global prefix is closed to this user: Ubuntu's npm has /usr/local,
// root's, and no lib/node_modules yet (npm makes it: the nearest folder there must be open). Env for that one run, never
// ~/.npmrc: nvm refuses a prefix there. npm: the command as the script names it. An npm that names no path: as it is.
export const npmPrefix = (npm = 'npm') =>
  `p=$(${npm} prefix -g 2>/dev/null); case $p in /*) for d in "$p/lib/node_modules" "$p/bin"; do until [ -e "$d" ]; do d=\${d%/*}; d=\${d:-/}; done; [ -w "$d" ] || export NPM_CONFIG_PREFIX="$HOME/.local"; done ;; esac`

// codegraph: its npm package (npm may be brew's node). graphify: the graphifyy Python package (uv, else pipx: pip
// --user lands off PATH on macOS and is refused by PEP 668 distros), then `graphify install`, which puts its skill
// into ~/.claude/skills.
export const CODEGRAPH_NPM = '@colbymchenry/codegraph'
const CODEGRAPH = `${BREW_PATH}; command -v npm >/dev/null || { echo "duckdock: installing codegraph needs npm (Node.js)"; exit 1; }; ${npmPrefix()}; exec npm i -g ${CODEGRAPH_NPM}`
export const GRAPHIFY_PKG = [
  `${BREW_PATH}; PATH=$HOME/.local/bin:$PATH`,
  'if command -v uv >/dev/null; then uv tool install --upgrade graphifyy; elif command -v pipx >/dev/null; then pipx install graphifyy; else echo "duckdock: installing graphify needs uv or pipx"; exit 1; fi || exit 1',
].join('; ')
const GRAPHIFY = `${GRAPHIFY_PKG}; exec graphify install`
// floorplan: a Claude Code plugin from its GitHub marketplace (adding a known one fails; the install still runs).
const FLOORPLAN =
  'PATH=$HOME/.local/bin:$PATH; command -v claude >/dev/null || { echo "duckdock: floorplan is a Claude Code plugin: install claude first"; exit 1; }; claude plugin marketplace add haydenschmitty/floorplan; exec claude plugin install floorplan@floorplan'

// gVisor for the sandboxes (hostd/box/docker.ts): Google's release archive, checked against its sha512, into
// /usr/local/bin, and a Docker runtime of duckdock's own name. overlay2=none: with gVisor's default, what a sandbox
// writes is lost at its stop and is not in `docker commit`. Docker reloads its settings: no container stops. A runsc
// that is there already is used as it is. All of it but the download needs root.
export const SANDBOX_RUNTIME = 'duckdock-runsc'
const GVISOR = (hidden?: boolean) =>
  [
    'set -e',
    '[ "$(uname -s)" = Linux ] || { echo "duckdock: gVisor runs on Linux only"; exit 1; }',
    'command -v docker >/dev/null || { echo "duckdock: install Docker first"; exit 1; }',
    'case $(uname -m) in x86_64|amd64) a=x86_64 ;; arm64|aarch64) a=aarch64 ;; *) echo "duckdock: no gVisor build for $(uname -m)"; exit 1 ;; esac',
    ...asRoot('gVisor', hidden),
    'r=$(PATH=$PATH:/usr/local/bin command -v runsc || true)',
    'if [ -z "$r" ]; then command -v curl >/dev/null || { echo "duckdock: installing gVisor needs curl"; exit 1; }; if command -v zstd >/dev/null; then f=gvisor.tar.zstd; else f=gvisor.tar.bz2; fi; u=https://storage.googleapis.com/gvisor/releases/release/latest/$a; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; cd "$d"; echo "duckdock: gVisor ($f) into /usr/local/bin"; curl -fsSLO "$u/$f"; curl -fsSLO "$u/$f.sha512"; sha512sum -c "$f.sha512"; $s tar --no-same-owner -xaf "$f" -C /usr/local/bin; r=/usr/local/bin/runsc; fi',
    `$s "$r" install --runtime ${SANDBOX_RUNTIME} -- --overlay2=none`,
    'if command -v systemctl >/dev/null; then $s systemctl reload docker; else $s kill -HUP "$(cat /var/run/docker.pid)"; fi',
    '"$r" --version',
  ].join('; ')

// Apple's container (hostd/box/apple.ts): the program by Homebrew, then its service and the Linux kernel of its VMs. Its
// storage is in duckdock's folder, unless this Mac's human has one already.
export const MIN_APPLE = '1.8.0' // an older one has no commit, or tells less
const APPLE = [
  'set -e; PATH=$PATH:/opt/homebrew/bin:/usr/local/bin',
  'm=0; [ "$(uname -sm)" = "Darwin arm64" ] && m=$(sw_vers -productVersion | cut -d. -f1)',
  `[ "$m" -ge 26 ] || { echo "duckdock: Apple's container needs macOS 26 or newer and Apple silicon"; exit 1; }`,
  `v=$(container --version 2>/dev/null | sed -n 's/.*version \\([0-9.]*\\).*/\\1/p')`,
  `if [ "$(printf '%s\\n' ${MIN_APPLE} "$v" | sort -V | head -1)" != ${MIN_APPLE} ]; then command -v brew >/dev/null || { echo "duckdock: no Homebrew on this Mac. Install the package from https://github.com/apple/container/releases, then try again"; exit 1; }`,
  // a new program does not work with the service of the old one
  '[ -z "$v" ] || [ -z "$(container ls -q 2>/dev/null)" ] || { echo "duckdock: this Mac runs containers on an older version. Stop them, then try again"; exit 1; }',
  '[ -z "$v" ] || container system stop >/dev/null 2>&1 || true',
  'if brew list container >/dev/null 2>&1; then brew upgrade container; else brew install container; fi; fi',
  'r="${DUCKDOCK_HOME:-$HOME/.duckdock}/apple"; t="$HOME/Library/Application Support/com.apple.container"',
  '[ -z "$(ls "$r/kernels" 2>/dev/null)" ] && [ -d "$t" ] && r=$t; mkdir -p "$r"',
  'container system status >/dev/null 2>&1 || container system start --app-root "$r" --enable-kernel-install --timeout 60',
  '[ -n "$(ls "$r/kernels" 2>/dev/null)" ] || container system kernel set --recommended',
  'container --version',
].join('; ')

// Not a Tool: host.status does not look for them, their state is the containers' engine's (box.list).
const ENGINES = ['gvisor', 'apple-container'] as const
type EngineTool = (typeof ENGINES)[number]
export const isEngineTool = (t: string): t is EngineTool => (ENGINES as readonly string[]).includes(t)
export type Installable = Tool | EngineTool
// What the host's queue takes: an agent over ACP from the catalog too (hostd/agents/acp-registry.ts).
export type Updatable = Installable | AcpId
// A program that only starts an agent (`npx pkg`, `docker run …`, a version manager's shim): its version and its package
// are not the agent's.
const LAUNCHERS =
  /^(node|npm|npx|pnpm|pnpx|yarn|bun|bunx|deno|tsx|uv|uvx|pipx|python[\d.]*|docker|podman|mise|asdf|volta(-shim)?|ssh|sudo|env|sh|bash|zsh|gh)$/
export const launches = (path: string) => LAUNCHERS.test(path.split('/').at(-1)!)
export const INSTALLABLE = [
  'claude',
  'codex',
  'opencode',
  'antigravity',
  'grok',
  'gh',
  'glab',
  'git',
  'tmux',
  'chrome',
  'adb',
  'codegraph',
  'graphify',
  'floorplan',
] as const satisfies readonly Tool[]
export const INSTALLS = [...INSTALLABLE, ...ENGINES] as const satisfies readonly Installable[]
export const hasInstall = (t: string): t is Installable => (INSTALLS as readonly string[]).includes(t)
export const installable = (t: string): t is Tool => (INSTALLABLE as readonly string[]).includes(t)

// A script of its own in front, in a subshell: its exec and exit end it alone.
const first = (has: string, script: string) => `command -v ${has} >/dev/null || ( ${script} ) || exit $?`
// The catalog's agents over ACP. npm and uv come first where the host has none; $2: a file for the folder where the
// package's program is.
export const npmAgentCmd = (spec: string, out: string, { hidden }: Hidden = {}) =>
  quiet(
    [
      'sh',
      '-c',
      `${BREW_PATH}; ${first('npm', `set -- npm; ${PKG(hidden)}`)}; ${npmPrefix()}; npm i -g "$1" && npm root -g > "$2"`,
      'sh',
      spec,
      out,
    ],
    hidden,
  )
export const uvAgentCmd = (spec: string, out: string, { hidden }: Hidden = {}) =>
  quiet(
    [
      'sh',
      '-c',
      `${BREW_PATH}; PATH=$HOME/.local/bin:$PATH; ${first(
        'uv',
        `if command -v brew >/dev/null; then exec brew install uv; fi; set -- https://astral.sh/uv/install.sh uv sh; ${RUN_URL}`,
      )}; uv tool install "$1" && uv tool dir --bin > "$2"`,
      'sh',
      spec,
      out,
    ],
    hidden,
  )
// $1 the archive (or the program itself), $2 its sha256 or none, $3 the version's folder, $4 the program in it. The
// folder appears whole or not at all.
const ARCHIVE = [
  'set -e',
  'u=$1; mkdir -p "${3%/*}"; t=$(mktemp -d "${3%/*}/.new.XXXXXX"); trap \'rm -rf "$t"\' EXIT; mkdir "$t/x"',
  'echo "duckdock: $u"; if command -v curl >/dev/null; then curl -fsSL "$u" -o "$t/f"; elif command -v wget >/dev/null; then wget -qO "$t/f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi',
  'if [ -n "$2" ]; then echo "$2  $t/f" > "$t/sum"; if command -v sha256sum >/dev/null; then sha256sum -c "$t/sum"; else shasum -a 256 -c "$t/sum"; fi; fi',
  'case ${u%%\\?*} in *.zip) if command -v unzip >/dev/null; then unzip -q "$t/f" -d "$t/x"; elif command -v python3 >/dev/null; then python3 -m zipfile -e "$t/f" "$t/x"; else echo "duckdock: this archive needs unzip"; exit 1; fi ;; *.tar.*|*.tgz) tar xf "$t/f" -C "$t/x" ;; *) mv "$t/f" "$t/x/$4" ;; esac',
  '[ -f "$t/x/$4" ] || { echo "duckdock: the archive has no $4"; exit 1; }',
  'chmod -R u+w "$t/x"; chmod +x "$t/x/$4"; rm -rf "$3"; mv "$t/x" "$3"',
].join('; ')
export const archiveCmd = (url: string, sha256: string, dir: string, cmd: string) => [
  'sh',
  '-c',
  ARCHIVE,
  'sh',
  url,
  sha256,
  dir,
  cmd,
]

// An agent's install (AgentTraits.install): its cask with Homebrew there, else its vendor's script.
// One that must be v2 (needsV2) warns over a v1 first.
function agentInstall(a: AgentKind): string[] {
  const { install: x, needsV2 } = AGENT_TRAITS[a]
  const pre = [...(x.cask ? [viaBrew(`--cask ${x.cask}`, true)] : []), ...(needsV2 ? [OPENCODE_V1] : [])]
  return ['sh', '-c', [...pre, RUN_URL].join('; '), 'sh', ...x.script]
}
// An agent's own update, where its installer was not brew's or npm's; null: none.
function agentUpdate(a: AgentKind): string[] | null {
  const { update, script } = AGENT_TRAITS[a].install
  if (update === 'script') return ['sh', '-c', RUN_URL, 'sh', ...script]
  return update && ['sh', '-c', update.sh]
}

// The argv the host runs, hidden or in a terminal tab.
export function installCmd(t: Installable, { hidden }: Hidden = {}): string[] {
  return quiet(
    isAgent(t)
      ? agentInstall(t)
      : t === 'gh'
        ? ['sh', '-c', `${viaBrew('gh')}; ${GH}`]
        : t === 'glab'
          ? ['sh', '-c', `${viaBrew('glab')}; ${GLAB}`]
          : t === 'codegraph'
            ? ['sh', '-c', CODEGRAPH]
            : t === 'graphify'
              ? ['sh', '-c', GRAPHIFY]
              : t === 'floorplan'
                ? ['sh', '-c', FLOORPLAN]
                : t === 'gvisor'
                  ? ['sh', '-c', GVISOR(hidden)]
                  : t === 'apple-container'
                    ? ['sh', '-c', APPLE]
                    : t === 'chrome'
                      ? ['sh', '-c', CHROME(hidden)]
                      : t === 'adb'
                        ? ['sh', '-c', ADB(hidden)]
                        : ['sh', '-c', PKG(hidden), 'sh', t],
    hidden,
  )
}

// The argv of an update the way the tool was installed (ToolStatus.via), or null where there is none. The package goes
// as an argument, so each script is the same text for every package. No Homebrew offer: the tool stays with
// its installer (npm's goes to ~/.local where npm's own prefix is closed). tag: the npm dist-tag it follows
// (hostd/agents/updates.ts readChannel).
export function updateCmd(
  t: Updatable,
  via?: ToolStatus['via'],
  { hidden, tag = 'latest' }: Hidden & { tag?: DistTag } = {},
): string[] | null {
  const a =
    via?.by === 'brew'
      ? ['sh', '-c', `${BREW_PATH}; exec brew upgrade "$@"`, 'sh', ...(via.cask ? ['--cask'] : []), via.pkg]
      : via?.by === 'npm'
        ? ['sh', '-c', `${BREW_PATH}; ${npmPrefix()}; exec npm i -g "$1@$2"`, 'sh', via.pkg, tag] // npm may be brew's node
        : isAgent(t)
          ? agentUpdate(t)
          : t === 'gh'
            ? ['sh', '-c', GH]
            : t === 'glab'
              ? ['sh', '-c', GLAB]
              : null
  return a && quiet(a, hidden)
}

// After an install or update and a fresh PATH: ok once the tool is there (an update needs exit 0 too), missing when it
// exited 0 and still is not, else failed. hostd's op (hostd/host-ops.ts) and a terminal run's (client/installs/install.ts).
export const installResult = (present: boolean, code: number, update: boolean): 'ok' | 'missing' | 'failed' =>
  present && (!update || code === 0) ? 'ok' : code === 0 ? 'missing' : 'failed'
