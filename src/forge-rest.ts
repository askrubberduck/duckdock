// What the forge ports share: one REST call of a port with no CLI (JSON in and out, the token in a header), and the
// pieces every port but gh's needs.
import type { ForgeCx } from './forges.ts'
import { runFile } from './hostd/proc.ts'
import { HostError, prNumber } from './protocol.ts'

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

// The answer's JSON, and its headers (a page's continuation token).
export async function rest(a: RestApi, method: string, path: string, body?: object) {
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
  if (r.ok) return { json, headers: r.headers }
  throw fail(a.said(json) || `HTTP ${r.status}`)
}

// Every page of a list, read by the place the last one named (none: the first). Past PAGES pages, refused: a merge
// gate must not read a part.
export const PAGES = 50
export async function pages<T, At>(
  what: string,
  read: (at: At | undefined) => Promise<{ items: T[]; next?: At | null }>,
): Promise<T[]> {
  const out: T[] = []
  let at: At | undefined
  for (let page = 0; page < PAGES; page++) {
    const { items, next } = await read(at)
    out.push(...items)
    if (!next) return out
    at = next
  }
  throw new Error(`${what}: more than ${PAGES} pages`)
}

// A merge that runs on after its call: read again each second till done, for MERGE_WAIT_MS at most; then the PR poll
// reads it.
const MERGE_WAIT_MS = 30_000
export async function settle<T>(x: T, done: (x: T) => boolean, again: (x: T) => Promise<T>): Promise<T> {
  for (const end = Date.now() + MERGE_WAIT_MS; Date.now() < end && !done(x);) {
    await Bun.sleep(1000)
    x = await again(x)
  }
  return x
}

// A PR's number, from its URL as the factory stores it or as a client names it; what: the forge's word for one.
export function prRef(pr: string, what: string) {
  const n = prNumber(pr) ?? Number(pr)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a ${what}: ${pr}`)
  return n
}

// A new PR's title: head's last commit's.
export const subjectOf = (cx: ForgeCx, head: string) =>
  runFile(['git', 'log', '-1', '--format=%s', head, '--'], { cwd: cx.cwd, env: cx.env }).then(
    (r) => (r.code === 0 && r.stdout.trim()) || head,
  )

// The refspec of a forge that keeps no ref of a PR's head in git: the head branch itself (a fork's head: by its sha, gh.ts).
export const headBranch = (name: string) => (n: number, branch: string | null) => {
  if (!branch) throw new Error(`${name}: PR ${n} names no head branch`)
  return `refs/heads/${branch}`
}

// A call its port has no cap for.
export const cannot = (name: string, what: string) => () =>
  Promise.reject(new HostError('forge', `${name} cannot ${what} yet`))
