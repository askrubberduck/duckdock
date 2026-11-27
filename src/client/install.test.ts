import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { INSTALLABLE, installCmd, SUDO_EXIT, updateCmd, type Installable } from '../install-cmd.ts'
import { upgradeCmd } from './install.ts'

// Each install command runs as the terminal tab runs it (sh -c on the "host"), with a PATH of stand-ins only: no real
// curl, wget, sudo, package manager or brew is reachable (/opt/homebrew/bin and /usr/local/bin are checked below).
const dir = mkdtempSync(join(tmpdir(), 'dd-install-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const REAL = [
  'sh',
  'bash',
  'mktemp',
  'rm',
  'cat',
  'env',
  'grep',
  'tar',
  'cp',
  'mkdir',
  'sha256sum',
  'shasum',
  'unzip',
  'gzip',
  'basename',
  'perl',
]

function host(name: string, fakes: Record<string, string>, uid = 1000, missing: string[] = []) {
  const root = join(dir, name),
    bin = join(root, 'bin'),
    home = join(root, 'home')
  mkdirSync(bin, { recursive: true })
  mkdirSync(home, { recursive: true })
  for (const r of REAL.filter((x) => !missing.includes(x))) {
    const p = Bun.which(r)
    if (p && !existsSync(join(bin, r))) symlinkSync(p, join(bin, r))
  }
  const all = { uname: 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac', id: `echo ${uid}`, ...fakes }
  for (const [n, body] of Object.entries(all))
    writeFileSync(join(bin, n), `#!/bin/sh\nprintf '%s\\n' "${n} $*" >> "${root}/calls"\n${body}\n`, { mode: 0o755 })
  const run = (tool: Installable, answer?: string, argv = installCmd(tool)) => {
    const r = Bun.spawnSync(argv, {
      env: { PATH: bin, HOME: home },
      cwd: root,
      stdin: answer === undefined ? 'ignore' : Buffer.from(answer),
    })
    const calls = existsSync(join(root, 'calls'))
      ? readFileSync(join(root, 'calls'), 'utf8')
          .trim()
          .split('\n')
          .filter((l) => !/^(uname|id) /.test(l))
      : []
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString(), calls, home }
  }
  return { run, root, bin }
}

// Every argv a tab may run: installs, and updates by each way of installing.
const VIAS = [undefined, { by: 'brew', pkg: 'codex', cask: true }, { by: 'npm', pkg: '@openai/codex' }] as const
const ALL = INSTALLABLE.flatMap((t) =>
  [{}, { hidden: true }].flatMap((how) =>
    [installCmd(t, how), ...VIAS.map((v) => updateCmd(t, v, how))]
      .filter((a) => a !== null)
      .map((a) => [t, a] as const),
  ),
)

test("every install and update command is one line with no '!', for csh login shells", () => {
  for (const [t, argv] of ALL)
    for (const a of argv) expect([t, a.includes('\n') || a.includes('!')]).toEqual([t, false])
})

// The command looks for brew in /home/linuxbrew first: a machine with it (GitHub's Ubuntu runners) would run it.
test.skipIf(existsSync('/home/linuxbrew/.linuxbrew/bin/brew'))(
  "gh: the release archive, checked against the release's checksums, into ~/.local/bin; a bad checksum installs nothing",
  () => {
    const files = join(dir, 'release')
    mkdirSync(join(files, 'gh_9.9.9_linux_amd64/bin'), { recursive: true })
    writeFileSync(join(files, 'gh_9.9.9_linux_amd64/bin/gh'), '#!/bin/sh\necho "gh version 9.9.9"\n', { mode: 0o755 })
    Bun.spawnSync(['tar', 'czf', 'gh_9.9.9_linux_amd64.tar.gz', 'gh_9.9.9_linux_amd64'], { cwd: files })
    const sum = new Bun.CryptoHasher('sha256')
      .update(readFileSync(join(files, 'gh_9.9.9_linux_amd64.tar.gz')))
      .digest('hex')
    // curl stand-in: the latest-release redirect, and -O downloads from the fixture dir.
    const curl = (sums: string) =>
      `case "$*" in *-w*) printf %s https://github.com/cli/cli/releases/tag/v9.9.9 ;; *-fsSLO*) for u; do :; done; f=\${u##*/}; `
      + `if [ "$f" = gh_9.9.9_checksums.txt ]; then printf '%s\\n' '${sums}' > "$f"; else cp "${files}/$f" .; fi ;; esac`
    const good = host('gh-good', { curl: curl(`${sum}  gh_9.9.9_linux_amd64.tar.gz`) }).run('gh')
    expect(good.code).toBe(0)
    expect(good.out).toContain('gh version 9.9.9')
    expect(existsSync(join(good.home, '.local/bin/gh'))).toBe(true)

    const bad = host('gh-bad', { curl: curl(`${'0'.repeat(64)}  gh_9.9.9_linux_amd64.tar.gz`) }).run('gh')
    expect(bad.code).not.toBe(0)
    expect(existsSync(join(bad.home, '.local/bin/gh'))).toBe(false)

    // The latest-release redirect didn't land on a tag (a changed page, a captive portal): no version, no guessing.
    const tagless = host('gh-notag', {
      curl: 'case "$*" in *-w*) printf %s https://github.com/cli/cli/releases ;; *) exit 22 ;; esac',
    }).run('gh')
    expect([tagless.code, tagless.out.trim()]).toEqual([
      1,
      "duckdock: could not find gh's latest release (got https://github.com/cli/cli/releases)",
    ])
  },
)

test('through a csh login shell, as ssh hands the quoted line to it, the command runs the same', () => {
  const h = host('csh', { 'apt-get': '', sudo: '' })
  const line = installCmd('git')
    .map((a) => `'${a.replaceAll("'", `'\\''`)}'`)
    .join(' ') // conn.ts terminalArgv's quoting
  for (const shell of ['csh', 'tcsh']) {
    const p = Bun.which(shell)
    if (!p) continue
    if (!existsSync(join(h.bin, shell))) symlinkSync(p, join(h.bin, shell))
    rmSync(join(h.root, 'calls'), { force: true })
    const r = Bun.spawnSync([shell, '-c', line], { env: { PATH: h.bin, HOME: join(h.root, 'home') } })
    expect([shell, r.exitCode, readFileSync(join(h.root, 'calls'), 'utf8').trim().split('\n').at(-1)]).toEqual([
      shell,
      0,
      'sudo sh -c apt-get -o DPkg::Lock::Timeout=300 update && apt-get -o DPkg::Lock::Timeout=300 install -y git',
    ])
  }
})

test("every command reaches the host's sh byte for byte through csh and tcsh", () => {
  const bin = join(dir, 'argv-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'sh'), `#!/bin/sh\nshift\nprintf '%s' "$1" > "${dir}/script"\n`, { mode: 0o755 })
  for (const shell of ['csh', 'tcsh']) {
    const p = Bun.which(shell)
    if (!p) continue
    for (const [t, argv] of ALL) {
      const line = argv.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ')
      Bun.spawnSync([p, '-c', line], { env: { PATH: bin } })
      expect([shell, t, readFileSync(join(dir, 'script'), 'utf8')]).toEqual([shell, t, argv[2]!])
    }
  }
})

// A hidden run (client/installs.ts) can answer nothing: sudo -n stops at a password with SUDO_EXIT, and no script
// reads the stdin it is given.
test('hidden: sudo -n with its own exit, stdin closed', () => {
  const hidden = { hidden: true }
  // sudo wants a password: sudo -n fails, the run stops before the package manager, with SUDO_EXIT
  const pw = host('apt-sudo-pw', { 'apt-get': '', sudo: 'case "$1" in -n) exit 1 ;; esac' })
  const r = pw.run('git', undefined, installCmd('git', hidden))
  expect([r.code, r.out.includes('needs an admin password'), r.calls]).toEqual([SUDO_EXIT, true, ['sudo -n true']])
  // no password asked: sudo -n runs it
  const ok = host('apt-sudo-nopw', { 'apt-get': '', sudo: '' }).run('git', undefined, installCmd('git', hidden))
  expect([ok.code, ok.calls.at(-1)]).toEqual([
    0,
    'sudo -n sh -c apt-get -o DPkg::Lock::Timeout=300 update && apt-get -o DPkg::Lock::Timeout=300 install -y git',
  ])
  // every hidden script closes its stdin first; the terminal's keep it
  for (const a of [
    ...INSTALLABLE.map((t) => installCmd(t, hidden)),
    updateCmd('codex', VIAS[1], hidden)!,
    upgradeCmd('cask', hidden),
  ])
    expect(a[2]!.startsWith('exec </dev/null; ')).toBe(true)
  expect(installCmd('git')[2]!.includes('</dev/null')).toBe(false)
})
