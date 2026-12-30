import { prepPkgs } from '../../kits/setup-kit.ts'
import { aliasOf, blockError, extra, kv, type Resolved, validKeyFile } from '../../lib/sshconfig.ts'
import { VERSION } from '../../protocol.ts'
import type { Prep } from '../../serve/prep.ts'
import type { CheckStep } from '../hosts/deploy.ts'
import { prepPrompts, prepSteps } from '../hosts/prep.ts'
// Add host and Settings › Connection without ssh: made-up ~/.ssh/config aliases, duckdock's own blocks in memory. A
// check fails at connect for ~/.ssh/id_rsa (the host takes no such key), for mac-mini's unknown host key until trusted, and
// passes otherwise.
export function mockSsh() {
  const own = new Map([
    [
      'server-1',
      'Host server-1\n  HostName 10.0.4.12\n  User me\n  Port 2222\n  IdentityFile ~/.ssh/id_ed25519\n  ProxyJump bastion\n  ServerAliveInterval 15',
    ],
  ])
  const config: Record<string, Partial<Resolved>> = {
    bastion: { user: 'me', hostname: 'bastion.example.com', port: 22, identity: '~/.ssh/id_ed25519' },
    'build-box': { user: 'me', hostname: 'build-box.lan', port: 22, identity: '~/.ssh/id_ed25519', jump: 'bastion' },
    'staging-db': {
      user: 'deploy',
      hostname: '10.0.9.40',
      port: 22,
      identity: '~/.ssh/deploy_ed25519',
      jump: 'bastion',
    },
    'mac-mini': { user: 'me', hostname: 'mac-mini.local', port: 22 },
    pi: { user: 'pi', hostname: '192.168.1.31', port: 2201, identity: '~/.ssh/id_ed25519' },
  }
  const fields = (raw: string): Partial<Resolved> => {
    const v = (k: string) =>
      raw
        .split('\n')
        .map(kv)
        .find((x) => x?.key === k)?.value
    return {
      hostname: v('hostname'),
      user: v('user') ?? 'me',
      port: Number(v('port') ?? 22),
      identity: v('identityfile'),
      jump: v('proxyjump'),
    }
  }
  const MINI_KEY = 'ED25519 SHA256:yCdFP4PNojaoVS7fdKt4L9pfxm24+IQBrLJN/FOYVf8'
  let miniTrusted = false
  const fresh = new Set<string>()
  const of = (a: string) => (own.has(a) ? fields(own.get(a)!) : config[a])
  return {
    hosts: async () =>
      [...own.keys(), ...Object.keys(config)].map((alias) => ({ alias, own: own.has(alias), ...of(alias) })),
    get: async (alias: string) => {
      if (own.has(alias)) return { raw: own.get(alias)!, own: true, bin: extra(own.get(alias)!, 'bin') }
      const r = config[alias] ?? { hostname: alias }
      return {
        raw: [
          `Host ${alias}`,
          `  HostName ${r.hostname}`,
          r.user && `  User ${r.user}`,
          r.port && r.port !== 22 && `  Port ${r.port}`,
          r.identity && `  IdentityFile ${r.identity}`,
          r.jump && `  ProxyJump ${r.jump}`,
        ]
          .filter(Boolean)
          .join('\n'),
        own: false,
      }
    },
    set: async (alias: string, raw: string, _user?: boolean) => {
      const e = blockError(raw),
        was = own.get(alias)
      if (e || aliasOf(raw) !== alias)
        throw new Error(e ? `line ${e.line}: invalid` : `the block is for ${aliasOf(raw)}`)
      own.set(alias, raw)
      return was
    },
    unset: async (alias: string, raw?: string, _user?: boolean) =>
      void (raw === undefined ? own.delete(alias) : own.set(alias, raw)),
    // No ssh; mock hosts never reach the user's hosts file. Fails as a check would, for ~/.ssh/id_rsa.
    deploy: async (alias: string, log: (s: string) => void) => {
      await Bun.sleep(200) // a deploy takes a while: a second add meets the first in flight
      if (of(alias)?.identity === '~/.ssh/id_rsa')
        throw new Error(`ssh ${alias} uname -sm: Permission denied (publickey).`)
      log(`[mock] deployed to ${alias}`)
    },
    // signal: cancelled, the steps stop with nothing more emitted.
    check: async (target: { alias?: string; raw?: string }, emit: (s: CheckStep) => void, signal?: AbortSignal) => {
      const alias = target.raw ? aliasOf(target.raw) : target.alias!
      const r = (target.raw ? fields(target.raw) : of(alias)) ?? { hostname: alias, user: 'me', port: 22 }
      const out = (s: CheckStep) => !signal?.aborted && (emit(s), true)
      const nap = (ms: number) =>
        new Promise<void>((ok) => {
          const t = setTimeout(ok, ms)
          signal?.addEventListener('abort', () => (clearTimeout(t), ok()), { once: true })
        })
      const step = async (s: CheckStep['step'], ms: number, detail: string, more?: Partial<CheckStep>) =>
        out({ step: s, state: 'run' }) && (await nap(ms), out({ step: s, state: 'ok', ms, detail, ...more }))
      const { user, hostname } = r
      if (
        !(await step('resolve', 38, `${user}@${hostname}:${r.port}${r.jump ? ` via ${r.jump}` : ''}`, {
          user,
          hostname,
        }))
      )
        return false
      if (r.identity === '~/.ssh/id_rsa' || fresh.has(r.identity ?? '')) {
        out({ step: 'connect', state: 'run' })
        await nap(1200)
        out({
          step: 'connect',
          state: 'fail',
          ms: 1200,
          why: 'Permission denied (publickey).',
          detail: `$ ssh ${alias} true\n${r.user}@${r.hostname}: Permission denied (publickey).`,
        })
        return false
      }
      if (r.hostname === 'mac-mini.local' && !miniTrusted) {
        out({ step: 'connect', state: 'run' })
        await nap(400)
        const why = 'Host key verification failed.'
        const no = `No ED25519 host key is known for ${r.hostname} and you have requested strict checking.`
        out({
          step: 'connect',
          state: 'fail',
          ms: 400,
          why,
          detail: `$ ssh ${alias} true\n${no}\n${why}`,
          key: MINI_KEY,
        })
        return false
      }
      const admin = user === 'root' ? 'root' : alias === 'pi' ? 'none' : alias === 'staging-db' ? 'nopass' : 'pass'
      return (
        !!(await step('connect', 812, user === 'root' ? '0' : '1000', { root: user === 'root' }))
        && !!(await step('platform', 64, 'Linux x86_64'))
        && !!(await step('hostd', 210, alias === 'staging-db' ? VERSION : ''))
        && !!(await step('logout', 40, '', { stops: alias === 'pi' }))
        && !!(await step('admin', 90, admin, { admin }))
      )
    },
    trust: async (target: { alias?: string; raw?: string }, key: string) => {
      if (key !== MINI_KEY) throw new Error('the host key changed since the check')
      miniTrusted = true
    },
    // A made-up key; its login asks for a password and adds it, as the real terminal would.
    // A check refuses a new key until its login (counted as done once its terminal opens).
    newKey: async (name: string) => {
      if (!validKeyFile(name)) throw new Error(`${name}: a key file name has letters, digits, ., _ and -`)
      if (['deploy_ed25519', 'id_ed25519', 'id_rsa'].includes(name) || fresh.has(`~/.ssh/${name}`))
        throw new Error(`~/.ssh/${name} exists`)
      fresh.add(`~/.ssh/${name}`)
      return `~/.ssh/${name}`
    },
    keyLogin: async (_target: { alias?: string; raw?: string }, key: string) => (
      fresh.delete(key),
      ['sh', '-c', 'printf "password: "; read -r p; echo "[mock] $0.pub added to ~/.ssh/authorized_keys"', key]
    ),
    // Prepare server: each step's markers, as hosts/prep.sh prints them, and the prompts that prepPrompts says it asks.
    // The step pkg comes first when the kit has packages, as serve's prepArgv adds it.
    prep: async (target: { alias?: string; raw?: string }, p: Prep) => {
      const alias = target.raw ? aliasOf(target.raw) : target.alias!
      const login = (target.raw ? fields(target.raw) : of(alias))?.user ?? 'me'
      const pkg = !!p.kit && prepPkgs(p.kit).names.length > 0 && !p.steps.includes('pkg')
      const steps = prepSteps({ ...p, steps: pkg ? ['pkg', ...p.steps] : p.steps })
      const ask = prepPrompts({ ...p, steps }, login, login === 'root')
      return [
        'sh',
        '-c',
        '[ -z "$1" ] || { printf "%s" "$1"; read -r x; }; pw=$2; shift 2; for s; do echo "@@duckdock begin $s"; [ "$s" = sudo ] && [ -n "$pw" ] && { echo "duckdock: set a password for $pw"; printf "New password: "; read -r x; printf "Retype new password: "; read -r x; }; sleep 1; echo "[mock] $s"; echo "@@duckdock end $s 0"; done',
        'prep',
        ask.sudo ? `[sudo] password for ${login}: ` : '',
        ask.passwd ?? '',
        ...steps,
      ]
    },
    tailnet: async (alias: string) => `${alias}.tail-mock.ts.net`,
    keys: async () => [
      { path: '~/.ssh/deploy_ed25519', agent: false },
      { path: '~/.ssh/id_ed25519', agent: true },
      { path: '~/.ssh/id_rsa', agent: false },
    ],
  }
}
