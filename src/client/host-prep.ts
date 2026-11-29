// "Prepare server": the remote command that runs host-prep.sh through `ssh -tt <host> <command>`, so sudo and passwd
// ask in the terminal. The login shell may be csh: it rejects newlines and expands "!". So the script goes as one
// base64 word, and each arg in ''. The text import embeds the script in a compiled binary.
import { quote } from '../shell-words.ts'
import script from './host-prep.sh' with { type: 'text' }

export const PREP_STEPS = ['pkg', 'user', 'sudo', 'tailscale'] as const
export type PrepStep = (typeof PREP_STEPS)[number]
export type PrepOpts = {
  steps: PrepStep[]
  // This host's package names: the caller maps them to its manager.
  packages?: string[]
  // The worker user to create (step user). Empty: sudo applies to the login user.
  user?: string
  // "<type> <base64>" for the worker's authorized_keys.
  pubkey?: string
  sudo?: 'nopass' | 'pass' | 'keep'
  loginServer?: string
  tsHostname?: string
  // The path that authKeyUpload printed. The script deletes the file at its end.
  authKeyFile?: string
}

// The terminal's stdin carries the sudo password, so a Tailscale auth key goes before it: `ssh <host> <authKeyUpload>`
// with the key on stdin writes it to a new 0600 file and prints its path.
export const authKeyUpload = [
  'sh',
  '-c',
  quote(
    'umask 077; f=$(mktemp "${TMPDIR:-/tmp}/duckdock-key.XXXXXX") && cat >"$f" && echo "$f" || { rm -f "$f"; exit 1; }',
  ),
].join(' ')

// The same rules as the script's own checks: a bad value never gets to the server.
const RULES: [keyof PrepOpts, RegExp, string][] = [
  ['user', /^[a-z_][a-z0-9_-]{0,31}$/, 'a user name (a-z, 0-9, _ and -)'],
  ['pubkey', /^[a-z0-9@.-]+ [A-Za-z0-9+/=]+$/, '"<type> <base64>"'],
  ['loginServer', /^https?:\/\/[A-Za-z0-9.:-]+(\/[A-Za-z0-9./_-]*)?$/, 'an http(s) URL'],
  ['tsHostname', /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/, 'a hostname (A-Z, a-z, 0-9 and -)'],
  // The script also checks that the file is in /tmp or $TMPDIR: only the server knows its $TMPDIR.
  ['authKeyFile', /^(?!.*\/\.\.(\/|$))\/[A-Za-z0-9._/-]+$/, 'an absolute path without ".."'],
]
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/

// The steps the script runs: sudo in mode keep does nothing, so it is not sent.
export const prepSteps = (o: Pick<PrepOpts, 'steps' | 'sudo'>) =>
  o.steps.filter((s) => s !== 'sudo' || o.sudo !== 'keep')

// The passwords that the script may ask, by its own rules (host-prep.sh: sudo -v at the start, passwd in step sudo).
// root: the login is uid 0; login: its user name. sudo: sudo -v may ask the login's password. passwd: the user whose
// new password passwd may ask. Only the host sees sudo's rules and cache and /etc/shadow: this is an upper bound.
export function prepPrompts(o: Pick<PrepOpts, 'steps' | 'sudo' | 'user'>, login: string, root: boolean) {
  const steps = prepSteps(o)
  const sudo = !root && steps.length > 0
  const passwd = steps.includes('sudo') && o.sudo === 'pass' ? o.user || login : null
  return { sudo, passwd }
}

export function prepCommand(o: PrepOpts): string {
  for (const s of o.steps) if (!PREP_STEPS.includes(s)) throw new Error(`step must be one of ${PREP_STEPS.join(', ')}`)
  for (const p of o.packages ?? []) if (!PACKAGE.test(p)) throw new Error(`package must be a package name: ${p}`)
  for (const [k, re, what] of RULES) {
    const v = o[k]
    if (typeof v === 'string' && v && !re.test(v)) throw new Error(`${k} must be ${what}`)
  }
  if (o.steps.includes('user') && !o.user) throw new Error('user must be set for the step user')
  if (o.steps.includes('sudo') && !o.sudo) throw new Error('sudo must be set for the step sudo')
  const args = [
    prepSteps(o).join(','),
    (o.packages ?? []).join(' '),
    o.user ?? '',
    o.pubkey ?? '',
    o.sudo ?? '',
    o.loginServer ?? '',
    o.tsHostname ?? '',
    o.authKeyFile ?? '',
  ]
  return ['sh', '-c', quote('eval "$(printf %s "$0" | base64 -d)"'), btoa(script), ...args.map(quote)].join(' ')
}
