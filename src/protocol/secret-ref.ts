// An env value that names host secret NAME: hostd puts the secret's value in its place.
export const secretRef = (name: string) => `\${secret:${name}}`
// Each ${secret:NAME} in an env value; an empty NAME is one no host has.
export const SECRET_REF = /\$\{secret:([^}]*)\}/g
export const usesSecret = (v: string) => v.includes('${secret:')
// A value that is one ${secret:NAME} and nothing else (a kit's MCP env, a relay server's under a secret-looking name).
export const SECRET_ONLY = /^\$\{secret:[A-Z_][A-Z0-9_]*\}$/
// An env name that looks secret: its value is taken as a ${secret:NAME}, never as a literal. ponytail: a name
// heuristic; a literal value under another name goes unwarned.
export const SECRET_LIKE = /TOKEN|KEY|SECRET|PASSWORD|PASS|AUTH/i
// A URL with a password in it (postgres://user:pw@host).
export const URL_CREDS = /:\/\/[^/\s:@]+:[^/\s@]+@/
// The secret name an env name stands for: SECRET_ONLY's form (uppercase, any other character "_").
export const secretName = (k: string) =>
  k
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .replace(/^(?=\d)/, '_')
// An env value as an agent's config holds it, taken into the relay: under a secret-looking name, or with URL
// credentials, its ${secret:NAME}; else as it is.
export const envTaken = (k: string, v: string) =>
  SECRET_LIKE.test(k) || URL_CREDS.test(v) ? secretRef(secretName(k)) : v
// Arguments that carry a secret in plain text: a bearer or a token header, the value of a secret-looking flag
// (--api-key x, --api-key=x), a URL with a password. They are never masked: the human moves it into env.
export const secretArgs = (args: readonly string[]) =>
  args.some(
    (a, i) =>
      /\bBearer\s|^[\w-]*(token|authorization)[\w-]*\s*:/i.test(a)
      || URL_CREDS.test(a)
      || (/^--?[\w-]+=./.test(a) && SECRET_LIKE.test(a.split('=')[0]!))
      || (i > 0 && /^--?[\w-]+$/.test(args[i - 1]!) && SECRET_LIKE.test(args[i - 1]!) && !a.startsWith('-')),
  )
// args with each one secretArgs finds masked (***): for a listing an agent reads.
export const maskArgs = (args: readonly string[]) =>
  args.map((a, i) =>
    secretArgs([a]) || (i > 0 && secretArgs([args[i - 1]!, a]) && !secretArgs([args[i - 1]!])) ? '***' : a,
  )
// What an MCP server's definition holds in plain text (hostd refuses it from an agent, the app warns the human): env,
// the names whose value is a secret literal (a secret-looking name, or a URL with a password); line, a secret in the
// command or an argument.
export const plainSecrets = (d: { command: string; args?: readonly string[]; env?: Record<string, string> }) => ({
  env: Object.entries(d.env ?? {})
    .filter(([k, v]) => envTaken(k, v) !== v && !SECRET_ONLY.test(v))
    .map(([k]) => k),
  line: URL_CREDS.test(d.command) || secretArgs(d.args ?? []),
})
