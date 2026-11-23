// Installing a missing tool on a host: one sh command per tool, run hidden (no prompt can wait, stdin closed) or in a
// terminal tab there (so sudo and installer prompts work). It finds the platform and package manager itself. Agents
// and gh go into the user's home without sudo; git and tmux need the package manager, and without sudo the user is
// told what to ask an admin for. Each script is
// one line with no "!": a csh login shell rejects newlines and expands "!".
import { isAgent } from '../agents.ts'
import type { AgentKind, Tool, ToolStatus } from '../protocol.ts'
import { homeEnv, loginAuth, type LoginKind } from './native.ts'
import type { Client } from './types.ts'

// $1 the installer's URL, $2 its vendor, $3 the shell it needs, then env assignments: downloads it (curl, else wget)
// and runs it. The vendors' `curl … | sh`, but a failed download stops here instead of piping nothing into a shell
// that then succeeds.
const RUN_URL = [
  'u=$1; who=$2; run=$3; shift 3',
  `command -v "$run" >/dev/null || { echo "duckdock: $who's installer needs $run"; exit 1; }`,
  `f=$(mktemp) || exit 1; trap 'rm -f "$f"' EXIT`,
  'if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }',
  'env "$@" "$run" "$f"',
].join('; ')

// A hidden run's exit when sudo wants a password: the client offers the terminal (client/installs.ts).
export const SUDO_EXIT = 77
// How a command runs: hidden (sudo -n, stdin closed), or in a terminal (the default).
export type Hidden = { hidden?: boolean }

// $1 the package. brew needs no sudo; macOS without it gets a note. An ssh terminal has no login PATH: brew's dirs.
const PKG = (hidden?: boolean) =>
  [
    'p=$1; PATH=$PATH:/opt/homebrew/bin:/usr/local/bin',
    'if [ "$(uname -s)" = Darwin ]; then command -v brew >/dev/null && exec brew install "$p"; echo "duckdock: no Homebrew on this Mac. Install it (https://brew.sh, needs an admin account), then run: brew install $p"; exit 1; fi',
    'if command -v apt-get >/dev/null; then c="apt-get -o DPkg::Lock::Timeout=300 update && apt-get -o DPkg::Lock::Timeout=300 install -y $p"; elif command -v dnf >/dev/null; then c="dnf install -y $p"; elif command -v yum >/dev/null; then c="yum install -y $p"; elif command -v apk >/dev/null; then c="apk add $p"; elif command -v pacman >/dev/null; then c="pacman -S --noconfirm $p"; elif command -v zypper >/dev/null; then c="zypper install -y $p"; else echo "duckdock: no known package manager here. Ask your admin to install the package $p"; exit 1; fi',
    '[ "$(id -u)" = 0 ] && exec sh -c "$c"',
    'command -v sudo >/dev/null || { echo "duckdock: installing $p needs root and there is no sudo here. Ask your admin to run: $c"; exit 1; }',
    ...(hidden
      ? [`sudo -n true 2>/dev/null || { echo "duckdock: installing $p needs an admin password"; exit ${SUDO_EXIT}; }`]
      : []),
    `echo "duckdock: ${hidden ? 'sudo -n' : 'sudo'} sh -c '$c'"`,
    `${hidden ? 'sudo -n' : 'sudo'} sh -c "$c" || { r=$?; echo "duckdock: that needs an admin. Ask yours to run: $c"; exit $r; }`,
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

// Brew's dirs per OS, as in PKG: an ssh terminal has no login PATH.
const BREW_PATH =
  'case $(uname -s) in Darwin) PATH=$PATH:/opt/homebrew/bin:/usr/local/bin ;; *) PATH=$PATH:/home/linuxbrew/.linuxbrew/bin ;; esac'
// With Homebrew on the host, brew installs it; else the vendor's way. Casks are macOS-only.
const viaBrew = (pkg: string, cask = false) =>
  [
    BREW_PATH,
    `if ${cask ? '[ "$(uname -s)" = Darwin ] && ' : ''}command -v brew >/dev/null; then exec brew install ${pkg}; fi`,
  ].join('; ')
// A hidden run's script reads nothing: stdin closed, so a prompt fails instead of waiting.
const quiet = (argv: string[], hidden?: boolean) =>
  hidden ? argv.map((a, i) => (i === 2 ? `exec </dev/null; ${a}` : a)) : argv

// opencode's v2 installer puts it in ~/.opencode/bin, where its v1 installer did. Over a v1 it warns first: v2
// migrates opencode's data on its first start, and v1 can't open it after that.
const OPENCODE_V1 = `for o in opencode "$HOME/.opencode/bin/opencode"; do v=$("$o" --version 2>/dev/null) && break; done; case $v in 1.*|v1.*|"opencode 1."*|"opencode v1."*) echo "duckdock: this replaces opencode $v with v2. Once v2 has run, v1 can't open its sessions any more (v2 migrates them). If opencode --version still says 1.x afterwards, remove the old one (npm uninstall -g opencode-ai, or brew uninstall opencode)." ;; esac`

// codegraph: its npm package (npm may be brew's node). graphify: the graphifyy Python package (uv, else pipx: pip
// --user lands off PATH on macOS and is refused by PEP 668 distros), then `graphify install`, which puts its skill
// into ~/.claude/skills.
const CODEGRAPH = `${BREW_PATH}; command -v npm >/dev/null || { echo "duckdock: installing codegraph needs npm (Node.js)"; exit 1; }; exec npm i -g @colbymchenry/codegraph`
const GRAPHIFY = [
  `${BREW_PATH}; PATH=$HOME/.local/bin:$PATH`,
  'if command -v uv >/dev/null; then uv tool install --upgrade graphifyy; elif command -v pipx >/dev/null; then pipx install graphifyy; else echo "duckdock: installing graphify needs uv or pipx"; exit 1; fi || exit 1',
  'exec graphify install',
].join('; ')
// floorplan: a Claude Code plugin from its GitHub marketplace (adding a known one fails; the install still runs).
const FLOORPLAN =
  'PATH=$HOME/.local/bin:$PATH; command -v claude >/dev/null || { echo "duckdock: floorplan is a Claude Code plugin: install claude first"; exit 1; }; claude plugin marketplace add haydenschmitty/floorplan; exec claude plugin install floorplan@floorplan'

export type Installable = Tool
export const INSTALLABLE: Installable[] = [
  'claude',
  'codex',
  'opencode',
  'antigravity',
  'gh',
  'git',
  'tmux',
  'codegraph',
  'graphify',
  'floorplan',
]
export const installable = (t: string): t is Installable => (INSTALLABLE as string[]).includes(t)

// Each agent's install and, where its installer was not brew's or npm's, its update (null: none).
const AGENT_INSTALL: Record<AgentKind, { install: () => string[]; update: string[] | null }> = {
  claude: {
    install: () => [
      'sh',
      '-c',
      `${viaBrew('--cask claude-code', true)}; ${RUN_URL}`,
      'sh',
      'https://claude.ai/install.sh',
      'Anthropic',
      'bash',
    ],
    update: ['sh', '-c', 'PATH=$HOME/.local/bin:$PATH; exec claude update'],
  },
  codex: {
    install: () => [
      'sh',
      '-c',
      `${viaBrew('--cask codex', true)}; ${RUN_URL}`,
      'sh',
      'https://chatgpt.com/codex/install.sh',
      'OpenAI',
      'sh',
      'CODEX_NON_INTERACTIVE=1',
    ],
    update: [
      'sh',
      '-c',
      RUN_URL,
      'sh',
      'https://chatgpt.com/codex/install.sh',
      'OpenAI',
      'sh',
      'CODEX_NON_INTERACTIVE=1',
    ],
  },
  // ponytail: no brew for opencode, Homebrew has no v2 yet (beta); add viaBrew when a v2 formula ships.
  opencode: {
    install: () => [
      'sh',
      '-c',
      `${OPENCODE_V1}; ${RUN_URL}`,
      'sh',
      'https://opencode.ai/v2/install',
      'opencode',
      'bash',
    ],
    update: null,
  },
  // ponytail: no vendor script for agy, only the cask; elsewhere it points to its page.
  antigravity: {
    install: () => [
      'sh',
      '-c',
      `${viaBrew('--cask antigravity-cli', true)}; echo "duckdock: install the Antigravity CLI (agy) from https://antigravity.google/product/antigravity-cli, then check again"; exit 1`,
    ],
    update: null,
  },
}

// The argv the host runs, hidden or in a terminal tab.
export function installCmd(t: Installable, { hidden }: Hidden = {}): string[] {
  return quiet(
    isAgent(t)
      ? AGENT_INSTALL[t].install()
      : t === 'gh'
        ? ['sh', '-c', `${viaBrew('gh')}; ${GH}`]
        : t === 'codegraph'
          ? ['sh', '-c', CODEGRAPH]
          : t === 'graphify'
            ? ['sh', '-c', GRAPHIFY]
            : t === 'floorplan'
              ? ['sh', '-c', FLOORPLAN]
              : ['sh', '-c', PKG(hidden), 'sh', t],
    hidden,
  )
}

// The argv of an update the way the tool was installed (ToolStatus.via), or null where there is none. The package goes
// as an argument, so each script is the same text for every package. No Homebrew offer: the tool stays where it is.
export function updateCmd(t: Installable, via?: ToolStatus['via'], { hidden }: Hidden = {}): string[] | null {
  const a =
    via?.by === 'brew'
      ? ['sh', '-c', `${BREW_PATH}; exec brew upgrade "$@"`, 'sh', ...(via.cask ? ['--cask'] : []), via.pkg]
      : via?.by === 'npm'
        ? ['sh', '-c', `${BREW_PATH}; exec npm i -g "$1@latest"`, 'sh', via.pkg] // npm may be brew's node
        : isAgent(t)
          ? AGENT_INSTALL[t].update && [...AGENT_INSTALL[t].update]
          : t === 'gh'
            ? ['sh', '-c', GH]
            : null
  return a && quiet(a, hidden)
}

// duckdock's own update (SelfUpdate.brew), on the app's machine. The tap fetched first: brew's own auto-update can
// skip a tap it fetched within the day.
export const upgradeCmd = (brew: 'cask' | 'formula', { hidden }: Hidden = {}) =>
  quiet(
    [
      'sh',
      '-c',
      `${BREW_PATH}; brew update --quiet && exec brew upgrade ${brew === 'cask' ? '--cask ' : ''}askrubberduck/tap/duckdock`,
    ],
    hidden,
  )

// The install's or update's argv, null where there is no update. floorplan installs into the claude home its chats
// get (homeEnv, as a login), where hostd looks for it.
export async function installArgv(
  client: Pick<Client, 'call'>,
  host: string,
  t: Installable,
  up?: { via?: ToolStatus['via'] },
  how: Hidden = {},
): Promise<string[] | null> {
  if (up) return updateCmd(t, up.via, how)
  if (t !== 'floorplan') return installCmd(t, how)
  const hs = await client.call(host, 'settings.get', {}).catch(() => null)
  return [...homeEnv('claude', hs?.host), ...installCmd(t, how)]
}

// After the install: hostd re-reads its login-shell PATH (refresh), then says whether the tool is there now (an update that failed is still a fail).
export async function installDone(
  client: Pick<Client, 'call'>,
  host: string,
  tool: Installable,
  code: number,
  update = false,
): Promise<'ok' | 'missing' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  const st = await client.call(host, 'host.status', { refresh: true }).catch(() => null)
  if (st?.tools[tool] && (!update || code === 0)) return 'ok'
  return code === 0 ? 'missing' : 'fail'
}

// Signed in or not, null when unknown: one provider (target) by its saved credential in a fresh agent.providers, else
// the agent's login in host.status.
async function signedIn(client: Pick<Client, 'call'>, host: string, kind: LoginKind, target?: string) {
  if (target && kind !== 'gh') {
    const ps = await client.call(host, 'agent.providers', { agent: kind, refresh: true }).catch(() => null)
    return ps && ps.some((p) => p.id === target && p.saved)
  }
  // refresh: a cached answer predates the login (gh's and opencode's are kept a minute)
  const auth = loginAuth(await client.call(host, 'host.status', { refresh: true }).catch(() => null), kind)
  return auth?.auth === 'ok' ? true : auth?.auth === 'missing' ? false : null
}

// After a login: host.status says whether it took (retried: the CLI may write its credentials late), whatever the exit;
// one provider's (target) needs exit 0 too.
export async function loginDone(
  client: Pick<Client, 'call'>,
  host: string,
  kind: LoginKind,
  code: number,
  target?: string,
): Promise<'ok' | 'notYet' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  if (target && code !== 0) return 'fail' // a re-login finds the old credential saved: only the exit tells
  for (const ms of [0, 500, 1000, 2000]) {
    await new Promise((r) => setTimeout(r, ms))
    if ((await signedIn(client, host, kind, target)) === true) return 'ok'
  }
  return code === 0 ? 'notYet' : 'fail'
}

// After a logout: done once host.status says signed out (an unknown status is no proof); still: another login or an
// API key in the env keeps it.
export async function logoutDone(
  client: Pick<Client, 'call'>,
  host: string,
  kind: LoginKind,
  code: number,
  target?: string,
): Promise<'ok' | 'still' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  for (const ms of [0, 500, 1000]) {
    await new Promise((r) => setTimeout(r, ms))
    if ((await signedIn(client, host, kind, target)) === false) return 'ok'
  }
  return code === 0 ? 'still' : 'fail'
}
