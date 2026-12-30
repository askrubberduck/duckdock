// hosts/hosts.test.ts and hosts/lock.test.ts: a bun per case (hosts.ts reads XDG_CONFIG_HOME at import) and a stub ssh,
// in a temp dir of each file's own (one bun may run both: a shared one would go with the first file's afterAll).
import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function hostsHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'dd-hosts-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // hosts.ts and hosts/deploy.ts read XDG_CONFIG_HOME once, at import: each case in a bun of its own.
  function inBun(code: string, env: Record<string, string | undefined> = {}) {
    const r = Bun.spawnSync(
      [
        'bun',
        '-e',
        `const h = await import(${JSON.stringify(join(import.meta.dir, 'hosts.ts'))}); const d = await import(${JSON.stringify(join(import.meta.dir, 'deploy.ts'))});\n${code}`,
      ],
      {
        env: {
          ...process.env,
          DUCKDOCK_HOME: join(dir, 'home'),
          XDG_CONFIG_HOME: dir,
          DUCKDOCK_SSH: undefined,
          ...env,
        },
      },
    )
    if (r.exitCode) throw new Error(r.stderr.toString())
    return JSON.parse(r.stdout.toString())
  }

  // inBun, but not waiting: several at once.
  const inBunAsync = (code: string, env: Record<string, string | undefined> = {}) => {
    const p = Bun.spawn(
      [
        'bun',
        '-e',
        `const h = await import(${JSON.stringify(join(import.meta.dir, 'hosts.ts'))}); const d = await import(${JSON.stringify(join(import.meta.dir, 'deploy.ts'))});\n${code}`,
      ],
      {
        env: {
          ...process.env,
          DUCKDOCK_HOME: join(dir, 'home'),
          XDG_CONFIG_HOME: dir,
          DUCKDOCK_SSH: undefined,
          ...env,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    return p.exited.then(async (code) => {
      if (code) throw new Error(await new Response(p.stderr).text())
    })
  }

  // A config dir of its own, and a stub ssh writing its argv to calls: -G answers what the -F file says (its Port and
  // ProxyJump lines) after sleeping for slow, the rest as body.
  function stub(body: string, slow = 0) {
    const d = mkdtempSync(join(dir, 'c-')),
      ssh = join(d, 'ssh')
    writeFileSync(
      ssh,
      `#!/bin/sh
  echo "$@" >>${d}/calls
  case "$*" in
    *" -G "*) sleep ${slow}; cfg=$2; printf 'user me\\nhostname 10.0.0.9\\n'; grep -iE '^ *(port|proxyjump) ' "$cfg" | tr 'A-Z' 'a-z' | sed 's/^ *//' ;;
    ${body}
  esac
  `,
      { mode: 0o755 },
    )
    return { d, env: { XDG_CONFIG_HOME: d, DUCKDOCK_SSH: ssh } }
  }
  return { dir, inBun, inBunAsync, stub }
}
