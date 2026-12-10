// One REST call of a forge port with no CLI (SourceCraft, Azure DevOps): JSON in and out, the token in a header.
import type { ForgeCx } from './forges.ts'
import { HostError } from './protocol.ts'

// A variable as a CLI port's process gets it: the host env layer over hostd's own.
export const envOf = (cx: ForgeCx, k: string) => cx.env[k] ?? process.env[k]

export interface RestApi {
  name: string // the forge's, first in each error
  base: string
  auth: string // the authorization header
  token: string // never in an error's text: a plain env variable is no secret the redactor knows
  refused: string // a 401's text, kind forge
  said: (json: unknown) => string | null | undefined // the API's own message from a refusal's body
}

const LIMIT_MS = 30_000

export async function rest(a: RestApi, method: string, path: string, body?: object): Promise<unknown> {
  // the token and the header's credential (Basic: the token encoded) alike
  const hide = (s: string) => [a.token, a.auth.split(' ').at(-1)!].reduce((t, x) => t.split(x).join('***'), s)
  const fail = (what: string) => new Error(hide(`${a.name} ${method} ${path.split('?')[0]}: ${what}`))
  const r = await fetch(`${a.base}${path}`, {
    method,
    headers: { authorization: a.auth, accept: 'application/json', 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(LIMIT_MS),
  }).catch((e: Error) => Promise.reject(fail(e.message)))
  if (r.status === 401) throw new HostError('forge', a.refused)
  const text = await r.text()
  let json: unknown = null
  try {
    json = text.trim() ? JSON.parse(text) : null
  } catch {
    throw fail(`HTTP ${r.status}, not JSON`)
  }
  if (r.ok) return json
  throw fail(a.said(json) || `HTTP ${r.status}`)
}
