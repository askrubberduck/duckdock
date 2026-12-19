import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kitOf, kitTools, manifestToml } from '../kit.ts'
import {
  installLine,
  kitPlugins,
  prepPkgs,
  SETUP_ITEMS,
  type SetupId,
  setupIn,
  setupKit,
  setupLine,
  setupPlan,
  toolsWith,
} from './setup-kit.ts'

const dir = mkdtempSync(join(tmpdir(), 'dd-setup-kit-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const ALL = Object.keys(SETUP_ITEMS) as SetupId[]
const asKit = (k: ReturnType<typeof setupKit>) =>
  kitOf(new Map([['kit.toml', { data: new TextEncoder().encode(manifestToml(k)), x: false }]]))

// Catches an item that kit.toml refuses or that the editor reads back as other picks, a command lost on the way, and a
// default line that sh cannot read.
test('the whole catalog goes into kit.toml as the picks and reads back the same', () => {
  const commands = {
    jq: { install: 'brew install jq' },
    rtk: { setup: ' rtk init -g\n\n rtk init -g --codex ' },
    tmux: { setup: '' },
  }
  const kit = asKit(setupKit({ items: ALL, commands }, 'all'))
  expect(kit.manifest.tools).toEqual({ items: ALL })
  expect(setupIn(kitTools(kit.manifest))).toEqual(ALL)
  expect(kit.manifest.commands).toEqual({
    jq: { install: 'brew install jq' },
    rtk: { setup: 'rtk init -g\nrtk init -g --codex' },
  })
  // floorplan is a plugin of the kit, unless the human's line installs it
  expect(kitPlugins(kit.manifest).map((p) => p.name)).toEqual(['floorplan'])
  expect(kitPlugins({ ...kit.manifest, commands: { floorplan: { install: 'true' } } })).toEqual([])
  const lines = ALL.map((i) => `${installLine(i)}\n${setupLine(i, ['claude', 'codex', 'opencode', 'antigravity'])}`)
  writeFileSync(join(dir, 'lines.sh'), lines.join('\n'))
  expect(Bun.spawnSync(['sh', '-n', join(dir, 'lines.sh')]).exitCode).toBe(0)
  // rtk 1.3.0 refuses codex's --auto-patch, and asks about telemetry on a terminal
  expect(setupLine('rtk', ['claude', 'codex', 'opencode', 'antigravity', 'grok']).split('\n')).toEqual([
    'rtk init -g --auto-patch </dev/null',
    'rtk init -g --codex </dev/null',
    'rtk init -g --auto-patch --opencode </dev/null',
    'rtk init -g --auto-patch --agent antigravity </dev/null',
  ])
})

// Catches a pick that installs without what it runs on, or before it, and floorplan on a host without claude.
test('picks pull in what they need before themselves, and drop what cannot install', () => {
  const k = setupPlan(['codegraph', 'graphify', 'floorplan', 'antigravity'])
  expect(k.items).toEqual(['curl', 'antigravity', 'nodejs', 'npm', 'codegraph', 'uv', 'graphify'])
  expect(k.why).toEqual({ nodejs: ['codegraph'], npm: ['codegraph'], uv: ['graphify'], curl: ['antigravity', 'uv'] })
  expect(setupPlan(['floorplan', 'claude']).items).toEqual(['curl', 'claude', 'floorplan'])
  // Prepare server's: git always, sudo when a part needs it
  expect(prepPkgs({ items: ['tmux'] }).names).toEqual(['git', 'tmux'])
  expect(prepPkgs({ items: ['tmux'], sudo: true }).names).toEqual(['git', 'sudo', 'tmux'])
})

// Catches the human's pinned binary or unknown package lost when the tools change, and an old name kept beside its item.
test("toolsWith keeps the human's own entries and moves the catalog's into items", () => {
  const rg = { name: 'rg', url: 'https://example.com/rg.tar.gz', sha256: { 'linux-x64': '0'.repeat(64) } }
  const was = { pkg: [{ name: 'fd-find' }, { name: 'left-pad' }], npm: [{ name: 'pyright' }], bin: [rg] }
  expect(toolsWith(was, ['ripgrep', 'fd', 'pyright', 'uv'], 'x', {}).tools).toEqual({
    pkg: [{ name: 'left-pad' }],
    bin: [rg],
    items: ['uv', 'fd', 'pyright'],
  })
  expect(toolsWith(was, [], 'x', {}).tools).toEqual({ pkg: [{ name: 'left-pad' }], items: [] })
  expect(toolsWith(was, ['ripgrep'], 'x', { ripgrep: { install: 'cargo install ripgrep' } }).tools).toEqual({
    pkg: [{ name: 'left-pad' }],
    items: ['ripgrep'],
  })
  // a bin that an item needs stays, and floorplan's claude stays picked
  const bins = { bin: ['uv', 'claude'].map((name) => ({ ...rg, name })) }
  expect(toolsWith(bins, ['claude', 'graphify', 'floorplan'], 'x', {}).tools).toEqual({
    ...bins,
    items: ['claude', 'graphify', 'floorplan'],
  })
  // an install.sh that duckdock made names its items; one that another pulls in is no pick
  expect(setupIn({ pkg: ['git', 'curl'] }, '# duckdock setup kit\n# installs: uv graphify\n')).toEqual([
    'git',
    'graphify',
  ])
})

// Catches a library kit's tool that the wizard does not mark as brought: a manager's own name (Debian's fd-find,
// Alpine's build-base), the npm name, a bin by its command; and a name of no item marked.
test('setupIn finds the items a kit brings by any of their names', () => {
  for (const i of Object.keys(SETUP_ITEMS) as SetupId[]) {
    const x: { by: string; name?: string } = SETUP_ITEMS[i]
    if (x.by === 'pkg' || x.by === 'npm') expect(setupIn({ [x.by]: [x.name ?? i] })).toContain(i)
  }
  const cases: [Parameters<typeof setupIn>[0], SetupId[]][] = [
    [{ pkg: ['fd-find'] }, ['fd']],
    [{ pkg: ['docker.io'] }, ['docker']],
    [{ pkg: ['golang'] }, ['go']],
    [{ pkg: ['build-base'] }, ['build-essential']],
    [{ npm: ['@colbymchenry/codegraph'] }, ['codegraph']],
    [{ bin: ['rg', 'gcc', 'node'] }, ['ripgrep', 'build-essential', 'nodejs']],
    [{ bin: ['floorplan', 'nvm'] }, []], // no command shows them
    [{ pkg: ['left-pad'], npm: ['codegraph'], bin: ['ripgrep'] }, []],
    [{ pkg: ['@colbymchenry/codegraph'], npm: ['jq'] }, []], // each kind by its own installer
    [{ pkg: ['gh', 'claude'] }, []], // installed by a script, not by a manager
    [{ pkg: ['gcc', 'gcc-c++'] }, []], // dnf's build-essential is three packages
    [{ pkg: ['gcc', 'gcc-c++', 'make'] }, ['build-essential']],
    [undefined, []],
  ]
  for (const [tools, ids] of cases) expect(setupIn(tools)).toEqual(ids)
})

// Catches go's tools in ~/go/bin (no chat's PATH), the graphify skill that a kit carries written over, and a docker
// setup that a second run repeats or that fails for root or on macOS.
test("the lines on a host: go's tools in ~/.local/bin, graphify's skill kept, the user in group docker once", () => {
  const bin = join(dir, 'fresh')
  mkdirSync(bin)
  const stub = (n: string, body: string) => writeFileSync(join(bin, n), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const t of ['sh', 'true']) symlinkSync(Bun.which(t)!, join(bin, t))
  stub('uname', 'echo $OS')
  stub('id', 'case $1 in -u) echo $U ;; -un) echo duck ;; -nG) echo "$GROUPS_OF" ;; esac')
  stub('curl', 'exit 0')
  stub('docker', '[ -n "$REACH" ]')
  for (const t of ['sudo', 'uv', 'graphify']) stub(t, `echo "${t} $*" >> "$LOG"`)
  stub('go', 'echo "go $* GOBIN=$GOBIN" >> "$LOG"')
  writeFileSync(
    join(bin, 'all.sh'),
    ['set -e', installLine('gopls'), `(${installLine('graphify')})`, setupLine('docker', [])].join('\n'),
  )
  const run = (o: { os?: string; uid?: number; groups?: string; reach?: true }) => {
    const LOG = join(bin, 'log')
    rmSync(LOG, { force: true })
    const r = Bun.spawnSync(['sh', join(bin, 'all.sh')], {
      env: {
        PATH: bin,
        HOME: bin,
        LOG,
        OS: o.os ?? 'Linux',
        U: `${o.uid ?? 1000}`,
        GROUPS_OF: o.groups ?? 'duck sudo',
        REACH: o.reach ? '1' : '',
      },
    })
    return { code: r.exitCode, log: readFileSync(LOG, 'utf8').trim().split('\n').sort() }
  }
  const go = `go install golang.org/x/tools/gopls@latest GOBIN=${bin}/.local/bin`
  const uv = 'uv tool install --upgrade graphifyy',
    gf = 'graphify install'
  expect(run({})).toEqual({ code: 0, log: [go, gf, 'sudo -n usermod -aG docker duck', uv] })
  expect(run({ reach: true })).toEqual({ code: 0, log: [go, gf, uv] })
  expect(run({ uid: 0 })).toEqual({ code: 0, log: [go, gf, uv] })
  expect(run({ os: 'Darwin' })).toEqual({ code: 0, log: [go, gf, uv] })
  mkdirSync(join(bin, '.claude/skills/graphify'), { recursive: true })
  writeFileSync(join(bin, '.claude/skills/graphify/SKILL.md'), '')
  expect(run({ groups: 'duck docker' })).toEqual({ code: 0, log: [go, uv] })
})
