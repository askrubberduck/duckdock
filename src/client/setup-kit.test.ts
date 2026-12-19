import { afterAll, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kitOf, kitTools, manifestToml } from '../kit.ts'
import { installLine, SETUP_ITEMS, type SetupId, setupIn, setupKit, setupLine } from './setup-kit.ts'

const dir = mkdtempSync(join(tmpdir(), 'dd-setup-kit-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const enc = (s: string) => new TextEncoder().encode(s)
const asKit = (k: ReturnType<typeof setupKit>) =>
  kitOf(
    new Map([
      ['kit.toml', { data: enc(manifestToml(k.manifest)), x: false }],
      ...(k.install ? ([['install.sh', { data: enc(k.install), x: false }]] as const) : []),
    ]),
  )

// Catches a [tools] entry that kit.put refuses (a name with / and no cmd, a name with spaces), and an install.sh that
// sh cannot read (a quote of install-cmd's scripts gone wrong).
test('the whole catalog makes a kit that kitOf and sh accept', () => {
  const k = setupKit({ items: Object.keys(SETUP_ITEMS) as SetupId[], sudo: true }, 'box-setup')
  const kit = asKit(k)
  expect(kit.manifest.tools?.npm).toEqual([
    { name: '@colbymchenry/codegraph', cmd: 'codegraph' },
    { name: 'agent-browser' },
    { name: 'typescript', cmd: 'tsc' },
    { name: 'typescript-language-server' },
    { name: 'pyright' },
  ])
  // the editor reads a kit's picks back: [tools] by name, install.sh's by its # installs line
  expect(setupIn(kitTools(kit.manifest), k.install)).toEqual(k.items)
  expect(kit.manifest.tools?.pkg?.map((t) => t.name)).not.toContain('build-essential') // a dnf host has none
  writeFileSync(join(dir, 'all.sh'), k.install!)
  expect(Bun.spawnSync(['sh', '-n', join(dir, 'all.sh')]).exitCode).toBe(0)
  // [tools] alone: no install.sh, so no whole-version approval for plain packages
  const plain = setupKit({ items: ['tmux', 'jq'] }, 'plain')
  expect(plain.install).toBeNull()
  expect(asKit(plain).manifest.tools?.pkg?.map((t) => t.name)).toEqual(['git', 'tmux', 'jq'])
  // a library kit's: no git of its own, its plugins as [[plugins]]
  const plugins = [{ agent: 'claude' as const, name: 'superpowers', marketplace: 'claude-plugins-official' }]
  const lib = asKit(setupKit({ items: ['jq'], lib: true, plugins, head: { agents: ['claude'] } }, 'lib'))
  expect([lib.manifest.tools?.pkg, lib.manifest.plugins, lib.manifest.agents]).toEqual([
    [{ name: 'jq' }],
    plugins,
    ['claude'],
  ])
})

// Catches a pick that installs without what it runs on, and floorplan's install failing on a host without claude.
test('picks pull in their deps and drop what cannot install', () => {
  const k = setupKit({ items: ['codegraph', 'graphify', 'floorplan', 'antigravity'] }, 'x')
  expect(k.items).toEqual(['git', 'curl', 'antigravity', 'codegraph', 'graphify', 'uv', 'nodejs', 'npm'])
  expect(k.why).toEqual({ nodejs: ['codegraph'], npm: ['codegraph'], uv: ['graphify'], curl: ['antigravity', 'uv'] })
  expect(k.install).toContain('https://antigravity.google/cli/install.sh')
  expect(k.install).toContain('command -v agy >/dev/null')
  // uv's installer runs before graphify's, which needs it
  expect(k.install!.indexOf('astral.sh')).toBeLessThan(k.install!.indexOf('graphifyy'))
  const fp = setupKit({ items: ['floorplan', 'claude'] }, 'x').install!
  expect(fp.indexOf('claude.ai/install.sh')).toBeLessThan(fp.indexOf('plugin install floorplan'))
})

// Catches install.sh giving a manager another manager's name (apt's pkg-config is dnf's pkgconf-pkg-config), and an
// apt-get update for each package, and brew given two names as one.
test('install.sh installs the name of the host manager', () => {
  const run = (manager: string, os = 'Linux', exit = 0) => {
    const bin = join(dir, `${manager}${exit}`)
    mkdirSync(bin)
    const stub = (n: string, body: string) => (
      writeFileSync(join(bin, n), `#!/bin/sh\n${body}\n`),
      chmodSync(join(bin, n), 0o755)
    )
    // A closed PATH: the host's own managers and packages (CI's apt-get, pkg-config) stay out of reach.
    for (const t of ['sh', 'id', 'true']) symlinkSync(Bun.which(t)!, join(bin, t))
    stub('uname', `echo ${os}`)
    stub('sudo', '[ "$1" = -n ] && shift; exec "$@"')
    stub(manager, `echo "$*" >> ${join(bin, 'log')}; exit ${exit}`)
    writeFileSync(join(bin, 'install.sh'), setupKit({ items: ['fd', 'pkg-config'] }, 'x').install!)
    const r = Bun.spawnSync(['sh', join(bin, 'install.sh')], { env: { PATH: bin, HOME: bin } })
    const out = r.stdout.toString()
    if (exit)
      return {
        code: r.exitCode,
        steps: [...(out.match(/(?<=@@duckdock step ).*/g) ?? [])],
        end: out.trimEnd().split('\n').at(-1),
      }
    return { code: r.exitCode, log: readFileSync(join(bin, 'log'), 'utf8') }
  }
  expect(run('apt-get')).toEqual({
    code: 0,
    log: '-o DPkg::Lock::Timeout=300 update\n-o DPkg::Lock::Timeout=300 install -y fd-find pkg-config\n',
  })
  expect(run('dnf')).toEqual({ code: 0, log: 'install -y fd-find pkgconf-pkg-config\n' })
  expect(run('brew', 'Darwin')).toEqual({ code: 0, log: 'install fd\ninstall pkgconf\n' })
  // the one run fails: one step for it, its items named last
  const fails = { code: 1, steps: ['packages'], end: 'duckdock: failed: fd, pkg-config' }
  expect(run('dnf', 'Linux', 1)).toEqual(fails)
  expect(run('brew', 'Darwin', 1)).toEqual(fails)
})

// Catches a library kit's tool that the wizard does not mark as brought: a manager's own name (Debian's fd-find,
// Alpine's build-base), the npm name, a bin by its command; and a name of no item marked.
test('setupIn finds the items a kit brings by any of their names', () => {
  for (const i of Object.keys(SETUP_ITEMS) as SetupId[]) {
    const x: { by: string; name?: string } = SETUP_ITEMS[i]
    if (x.by !== 'script') expect(setupIn({ [x.by]: [x.name ?? i] })).toContain(i)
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

// Catches a changed install that still goes through [tools] or the managers' one run, a setup that runs before an
// install it needs, an item's lines without its step line (KitScript.step names the item before), a read-back that
// loses the item that left [tools], and a default line that sh cannot read.
test('commands: a changed install runs alone in install.sh, the setups after all installs, each under its step', () => {
  const commands = {
    jq: { install: 'brew install jq' },
    fd: { install: 'cargo install fd-find' },
    codegraph: { setup: setupLine('codegraph', ['claude', 'codex']) },
    rtk: { setup: ' rtk init -g\n\n rtk init -g --codex ' },
    tmux: { setup: '' },
  }
  const k = setupKit({ items: ['jq', 'fd', 'tmux', 'codegraph', 'rtk'], commands }, 'x')
  expect(k.manifest.tools?.pkg?.map((x) => x.name)).toEqual(['git', 'curl', 'tmux', 'nodejs', 'npm'])
  expect(k.manifest.tools?.npm).toEqual([{ name: '@colbymchenry/codegraph', cmd: 'codegraph' }])
  expect(k.manifest.commands).toEqual({
    fd: { install: 'cargo install fd-find' },
    jq: { install: 'brew install jq' },
    codegraph: { setup: 'codegraph install --yes --target claude,codex' },
    rtk: { setup: 'rtk init -g\nrtk init -g --codex' },
  })
  const sh = k.install!.split('\n')
  const at = (l: string) => sh.indexOf(l)
  expect(k.install).not.toContain('fd-find ;;') // out of the managers' run
  expect(at('echo "@@duckdock step jq"') + 1).toBe(at('command -v jq >/dev/null || { brew install jq'))
  expect(at('echo "@@duckdock step fd"') + 1).toBe(at('command -v fd >/dev/null || { cargo install fd-find'))
  expect(at('echo "@@duckdock step rtk"')).toBeGreaterThanOrEqual(0)
  const setups = sh.slice(at('echo "@@duckdock step codegraph"'), -3)
  expect(setups).toEqual([
    'echo "@@duckdock step codegraph"',
    'codegraph install --yes --target claude,codex || bad codegraph',
    'echo "@@duckdock step rtk"',
    'rtk init -g || bad rtk',
    'rtk init -g --codex || bad rtk',
  ])
  expect(at('echo "@@duckdock step codegraph"')).toBeGreaterThan(sh.findLastIndex((l) => l.startsWith('command -v')))
  expect(setupIn(kitTools(asKit(k).manifest), k.install)).toEqual(k.items)
  // rtk 1.3.0 refuses codex's --auto-patch, and asks about telemetry on a terminal
  expect(setupLine('rtk', ['claude', 'codex', 'opencode', 'antigravity', 'grok']).split('\n')).toEqual([
    'rtk init -g --auto-patch </dev/null',
    'rtk init -g --codex </dev/null',
    'rtk init -g --auto-patch --opencode </dev/null',
    'rtk init -g --auto-patch --agent antigravity </dev/null',
  ])
  // a setup alone makes an install.sh
  expect(setupKit({ items: ['tmux'], commands: { tmux: { setup: 'tmux -V' } } }, 'x').install).toContain(
    'tmux -V || bad tmux',
  )
  const all = (Object.keys(SETUP_ITEMS) as SetupId[]).map(
    (i) => `${installLine(i)}\n${setupLine(i, ['claude', 'codex', 'opencode', 'antigravity'])}`,
  )
  writeFileSync(join(dir, 'lines.sh'), all.join('\n'))
  expect(Bun.spawnSync(['sh', '-n', join(dir, 'lines.sh')]).exitCode).toBe(0)
})

// Catches a changed install's `A && B` ungrouped behind the present check (`command -v jq || A && B`): B ran on a host
// that has the tool.
test('a present tool runs no part of its changed install', () => {
  const bin = join(dir, 'present')
  mkdirSync(bin)
  for (const t of ['sh', 'touch']) symlinkSync(Bun.which(t)!, join(bin, t))
  writeFileSync(join(bin, 'jq'), '#!/bin/sh\n')
  chmodSync(join(bin, 'jq'), 0o755)
  const install = setupKit(
    { items: ['jq'], lib: true, commands: { jq: { install: 'touch a && touch b' } } },
    'x',
  ).install!
  writeFileSync(join(bin, 'install.sh'), install)
  const r = Bun.spawnSync(['sh', join(bin, 'install.sh')], { cwd: bin, env: { PATH: bin, HOME: bin } })
  expect([r.exitCode, existsSync(join(bin, 'a')), existsSync(join(bin, 'b'))]).toEqual([0, false, false])
})

// Catches go's tools in ~/go/bin (no chat's PATH), the graphify skill that a kit carries written over, and a docker
// setup that a second install.sh run repeats or that fails for root or on macOS.
test("install.sh on a host: go's tools in ~/.local/bin, graphify's skill kept, the user in group docker once", () => {
  const commands = { docker: { setup: setupLine('docker', []) } }
  const install = setupKit({ items: ['gopls', 'graphify', 'docker'], lib: true, commands }, 'x').install!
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
  // graphify is there only once uv "installed" it
  const text = install.replace('command -v graphify >/dev/null || ', '')
  expect(text).not.toBe(install)
  writeFileSync(join(bin, 'install.sh'), text)
  const run = (o: { os?: string; uid?: number; groups?: string; reach?: true }) => {
    const LOG = join(bin, 'log')
    rmSync(LOG, { force: true })
    const r = Bun.spawnSync(['sh', join(bin, 'install.sh')], {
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
