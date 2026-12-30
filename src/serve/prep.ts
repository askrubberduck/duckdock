// Prepare server's work on this machine (serve's host.prep, kit.setup and host.tailnet): the terminal's ssh argv with
// client/hosts/prep.sh, a setup kit's kit.toml, and the host's name in the tailnet.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import { ssh, terminalSsh, withTarget } from '../client/hosts/deploy.ts'
import { authKeyUpload, type PrepOpts, prepCommand } from '../client/hosts/prep.ts'
import { manifestToml } from '../kits/kit.ts'
import { prepPkgs, type SetupId, type SetupSelection, setupKit } from '../kits/setup-kit.ts'
import { runFile } from '../node/proc.ts'
import { tailscaleStatus } from '../schema/client.ts'

type Target = { alias?: string; raw?: string }
// What the dialog sends: the script's options, the login's key file for a new user's authorized_keys (its .pub read
// here), the kit's picks (their system packages go in the script's pkg step, with the terminal's sudo), and the
// Tailscale auth key (written to a 0600 file on the host first: the terminal's stdin carries the password).
export type Prep = Omit<PrepOpts, 'packages' | 'pubkey' | 'authKeyFile'> & {
  key?: string
  kit?: { items: readonly SetupId[]; sudo?: boolean }
  authKey?: string
}

export async function prepArgv(target: Target, p: Prep): Promise<string[]> {
  const { key, kit, authKey, ...o } = p
  const pub = key
    ? (await readFile(key.replace(/^~(?=\/)/, homedir()) + '.pub', 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ')
    : undefined
  const packages = kit ? prepPkgs(kit).names : []
  const steps = packages.length && !o.steps.includes('pkg') ? (['pkg', ...o.steps] as const) : o.steps
  // the options checked before the key goes to the host: a refusal after the upload would leave the key there
  prepCommand({
    ...o,
    steps: [...steps],
    packages,
    pubkey: pub,
    ...(authKey && { authKeyFile: '/tmp/duckdock-key.check' }),
  })
  const authKeyFile = authKey
    ? await withTarget(target, async (alias, config) => {
        const r = await runFile([...ssh(config), alias, authKeyUpload], { stdin: authKey.trim(), timeoutMs: 30_000 })
        if (r.code !== 0) throw new Error(`the auth key did not reach the host: ${r.stderr.trim() || `exit ${r.code}`}`)
        return r.stdout.trim().split('\n').at(-1)!
      })
    : undefined
  const cmd = prepCommand({ ...o, steps: [...steps], packages, pubkey: pub, authKeyFile })
  return [...terminalSsh(target).slice(0, -1), '-tt', terminalSsh(target).at(-1)!, cmd]
}

// The kit.toml of the editor's picks, for its preview.
export const setupKitToml = (sel: SetupSelection, name: string) => ({ toml: manifestToml(setupKit(sel, name)) })

// The host's MagicDNS name (`tailscale status --json`'s Self.DNSName, its last dot off); null: no tailnet there.
export async function tailnetName(alias: string) {
  const r = await runFile([...ssh(), alias, 'tailscale status --json'], { timeoutMs: 20_000 })
  if (r.code !== 0) return null
  let json: unknown
  try {
    json = JSON.parse(r.stdout)
  } catch {
    return null
  }
  const n = tailscaleStatus.safeParse(json).data?.Self?.DNSName.replace(/\.$/, '')
  return n && /^[A-Za-z0-9.-]+$/.test(n) ? n : null
}
