import { expect, test } from 'bun:test'

import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { installCmd, updateCmd } from '../client/install.ts'
import { loginCmd } from '../client/native.ts'
import { AGENTS, otherAgent } from '../protocol.ts'
import { importers } from './import.ts'

test('AGENT_TRAITS: what shared code asks of each agent', () => {
  expect(AGENT_TRAITS).toEqual({
    claude: {
      exe: 'claude',
      homeEnv: 'CLAUDE_CONFIG_DIR',
      homeDir: '.claude',
      anthropic: true,
      plan: true,
      roles: true,
      decides: true,
      commands: true,
      steersCommand: false,
      autoTitle: false,
      providers: false,
      usage: 'plan',
      console: 'console.anthropic.com',
      apiChoice: true,
      deviceLogin: false,
      needsV2: false,
    },
    codex: {
      exe: 'codex',
      homeEnv: 'CODEX_HOME',
      homeDir: '.codex',
      anthropic: false,
      plan: true,
      roles: false,
      decides: false,
      commands: false,
      steersCommand: true,
      autoTitle: true,
      providers: false,
      usage: 'plan',
      console: 'platform.openai.com',
      apiChoice: true,
      deviceLogin: true,
      needsV2: false,
    },
    opencode: {
      exe: 'opencode',
      homeEnv: 'OPENCODE_CONFIG_DIR',
      homeDir: null,
      anthropic: false,
      plan: false,
      roles: false,
      decides: false,
      commands: true,
      steersCommand: false,
      autoTitle: false,
      providers: true,
      usage: 'key',
      console: 'console.anthropic.com',
      apiChoice: false,
      deviceLogin: false,
      needsV2: true,
    },
    antigravity: {
      exe: 'agy',
      homeEnv: 'ANTIGRAVITY_APP_DATA_DIR',
      homeDir: null,
      anthropic: false,
      plan: false,
      roles: false,
      decides: false,
      commands: false,
      steersCommand: false,
      autoTitle: false,
      providers: false,
      usage: null,
      console: 'console.anthropic.com',
      apiChoice: false,
      deviceLogin: false,
      needsV2: false,
    },
  })
  expect(AGENTS.map(otherAgent)).toEqual(['codex', 'claude', 'claude', 'claude'])
  expect([...AGENTS, 'gh', 'git', 'tmux', 'typesafe'].filter(isAgent)).toEqual([...AGENTS])
})

test('per-agent tables: install, update, device login', () => {
  // As installCmd and updateCmd gave them before the per-agent table.
  expect(AGENTS.map((a) => installCmd(a))).toEqual([
    [
      'sh',
      '-c',
      'case $(uname -s) in Darwin) PATH=$PATH:/opt/homebrew/bin:/usr/local/bin ;; *) PATH=$PATH:/home/linuxbrew/.linuxbrew/bin ;; esac; if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null; then printf \'duckdock: Homebrew is here. Install with brew install --cask claude-code? [Y/n] \'; read a || a=n; case $a in n*|N*) ;; *) exec brew install --cask claude-code ;; esac; fi; u=$1; who=$2; run=$3; shift 3; command -v "$run" >/dev/null || { echo "duckdock: $who\'s installer needs $run"; exit 1; }; f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }; env "$@" "$run" "$f"',
      'sh',
      'https://claude.ai/install.sh',
      'Anthropic',
      'bash',
    ],
    [
      'sh',
      '-c',
      'case $(uname -s) in Darwin) PATH=$PATH:/opt/homebrew/bin:/usr/local/bin ;; *) PATH=$PATH:/home/linuxbrew/.linuxbrew/bin ;; esac; if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null; then printf \'duckdock: Homebrew is here. Install with brew install --cask codex? [Y/n] \'; read a || a=n; case $a in n*|N*) ;; *) exec brew install --cask codex ;; esac; fi; u=$1; who=$2; run=$3; shift 3; command -v "$run" >/dev/null || { echo "duckdock: $who\'s installer needs $run"; exit 1; }; f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }; env "$@" "$run" "$f"',
      'sh',
      'https://chatgpt.com/codex/install.sh',
      'OpenAI',
      'sh',
      'CODEX_NON_INTERACTIVE=1',
    ],
    [
      'sh',
      '-c',
      'for o in opencode "$HOME/.opencode/bin/opencode"; do v=$("$o" --version 2>/dev/null) && break; done; case $v in 1.*|v1.*|"opencode 1."*|"opencode v1."*) echo "duckdock: this replaces opencode $v with v2. Once v2 has run, v1 can\'t open its sessions any more (v2 migrates them). If opencode --version still says 1.x afterwards, remove the old one (npm uninstall -g opencode-ai, or brew uninstall opencode)." ;; esac; u=$1; who=$2; run=$3; shift 3; command -v "$run" >/dev/null || { echo "duckdock: $who\'s installer needs $run"; exit 1; }; f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }; env "$@" "$run" "$f"',
      'sh',
      'https://opencode.ai/v2/install',
      'opencode',
      'bash',
    ],
    [
      'sh',
      '-c',
      'case $(uname -s) in Darwin) PATH=$PATH:/opt/homebrew/bin:/usr/local/bin ;; *) PATH=$PATH:/home/linuxbrew/.linuxbrew/bin ;; esac; if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null; then printf \'duckdock: Homebrew is here. Install with brew install --cask antigravity-cli? [Y/n] \'; read a || a=n; case $a in n*|N*) ;; *) exec brew install --cask antigravity-cli ;; esac; fi; echo "duckdock: install the Antigravity CLI (agy) from https://antigravity.google/product/antigravity-cli, then check again"; exit 1',
    ],
  ])
  expect(AGENTS.map((a) => updateCmd(a))).toEqual([
    ['sh', '-c', 'PATH=$HOME/.local/bin:$PATH; exec claude update'],
    [
      'sh',
      '-c',
      'u=$1; who=$2; run=$3; shift 3; command -v "$run" >/dev/null || { echo "duckdock: $who\'s installer needs $run"; exit 1; }; f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; if command -v curl >/dev/null; then curl -fsSL "$u" -o "$f"; elif command -v wget >/dev/null; then wget -qO "$f" "$u"; else echo "duckdock: downloading needs curl or wget"; exit 1; fi || { echo "duckdock: could not download $u"; exit 1; }; env "$@" "$run" "$f"',
      'sh',
      'https://chatgpt.com/codex/install.sh',
      'OpenAI',
      'sh',
      'CODEX_NON_INTERACTIVE=1',
    ],
    null,
    null,
  ])
  expect(AGENTS.map((a) => loginCmd(a, undefined, true))).toEqual([
    ['claude', 'auth', 'login'],
    ['codex', 'login', '--device-auth'],
    ['opencode', 'auth', 'login', '--standalone'],
    ['agy'],
  ])
})

test('importers: what each agent can read, list and rename', async () => {
  const can = await Promise.all(
    AGENTS.map(async (a) => {
      const i = await importers[a]()
      return [a, !!i.session, !!i.list, !!i.rename]
    }),
  )
  expect(can).toEqual([
    ['claude', true, true, true],
    ['codex', true, true, true],
    ['opencode', true, false, true],
    ['antigravity', false, false, false],
  ])
})
