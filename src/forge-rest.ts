// What the forge ports share: one REST call of a port with no CLI (JSON in and out, the token in a header), and the
// pieces every port but gh's needs.
import { homedir } from 'node:os'

import type { ForgeCx, ForgePort } from './forges.ts'
import { gitLimits, netEnv } from './hostd/git.ts'
import { runFile } from './hostd/proc.ts'
import { FORGE_TOKENS, HostError, noToken, prNumber, type TokenForge } from './protocol.ts'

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

// The answer's JSON (undefined: not JSON, which only another accept allows), its text (a log), and its headers (a page's
// continuation token).
const JSON_TYPE = 'application/json'
export async function rest(a: RestApi, method: string, path: string, body?: object, accept = JSON_TYPE) {
  // the token and the header's credential (Basic: the token encoded) alike
  const hide = (s: string) => [a.token, a.auth.split(' ').at(-1)!].reduce((t, x) => t.split(x).join('***'), s)
  const fail = (what: string) => new Error(hide(`${a.name} ${method} ${path.split('?')[0]}: ${what}`))
  const r = await fetch(`${a.base}${path}`, {
    method,
    headers: { authorization: a.auth, accept, 'content-type': JSON_TYPE },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(LIMIT_MS),
  }).catch((e: Error) => Promise.reject(fail(e.message)))
  if (r.status === 401) throw new HostError('forge', a.refused)
  const text = await r.text()
  let json: unknown
  try {
    json = text.trim() ? JSON.parse(text) : null
  } catch {
    if (!r.ok || accept === JSON_TYPE) throw fail(`HTTP ${r.status}, not JSON`)
  }
  if (r.ok) return { json, text, headers: r.headers }
  throw Object.assign(fail(a.said(json) || `HTTP ${r.status}`), { status: r.status })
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

// A check's log as pr.checkLog shows it: its last 8 lines that say something, all: 60. ANSI colours go.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
export function logTail(name: string, log: string, all?: boolean) {
  const tail = log
    .replace(ANSI, '')
    .split('\n')
    .filter((l) => l.trim())
    .slice(all ? -60 : -8)
    .join('\n')
  if (!tail) throw new Error(`${name} printed no log`)
  return tail
}

// A port's rerunFailed by its rerun: each url once (two Azure policies may share a build).
export const rerunEach = (rerun: ForgePort['rerun']): ForgePort['rerunFailed'] =>
  async function (cx, picked, done) {
    for (const [url, group] of Map.groupBy(picked, (c) => c.url)) {
      if (!url) continue
      await rerun(cx, url)
      done(group)
    }
  }

// A call its port has no cap for.
export const cannot = (name: string, what: string) => () =>
  Promise.reject(new HostError('forge', `${name} cannot ${what} yet`))

// The token of a forge with no CLI, from the env.
export function tokenOf(cx: ForgeCx, kind: TokenForge) {
  const token = envOf(cx, FORGE_TOKENS[kind].env[0])
  if (!token) throw new HostError('forge', noToken(kind))
  return token
}

// The context of a call on no project: an owner's repositories.
export const homeCx = (env: Record<string, string>, repo: string | null = null): ForgeCx => ({
  cwd: homedir(),
  env,
  repo,
  onOrigin: true,
})

// Whether a repository's read (x) finds none: missing, or hidden from this token.
export const absent = (x: Promise<unknown>) =>
  x.then(
    () => false,
    (e: Error & { status?: number }) => e.status === 404 || Promise.reject(e),
  )

// owner/name, the owner's own path kept whole.
export const ownerName = (repo: string): [owner: string, name: string] => {
  const i = repo.lastIndexOf('/')
  return [repo.slice(0, i), repo.slice(i + 1)]
}

// git's credential for one clone or push: a helper (args: -c …) and what it reads from the env.
export interface GitLogin {
  args: string[]
  env?: Record<string, string>
}
// A token as git's password, for url's host alone, from the env: in no argument and no config. Each of these forges
// takes this user name with a token (Bitbucket names it, Azure and SourceCraft take any).
export const tokenLogin = (url: string, token: string): GitLogin => ({
  args: [
    ...['-c', 'credential.helper='],
    '-c',
    `credential.${new URL(url).origin}.helper=!f() { test "$1" = get && echo username=x-token-auth && echo "password=$DUCKDOCK_GIT_TOKEN"; }; f`,
  ],
  env: { DUCKDOCK_GIT_TOKEN: token },
})
async function net(what: string, cx: ForgeCx, login: GitLogin, args: string[]) {
  const env = { ...netEnv(cx.env), ...login.env }
  const r = await runFile(['git', ...login.args, ...args], { cwd: cx.cwd, env, timeoutMs: gitLimits.longMs })
  if (r.code !== 0) throw new Error(`git ${what}: ${r.stderr.trim() || `exit ${r.code}`}`)
}
export const cloneAs = (env: Record<string, string>, login: GitLogin, url: string, dir: string) =>
  net('clone', homeCx(env), login, ['clone', '-q', '--', url, dir])
// dir's origin set to a new repository, and its first push.
export async function publish(env: Record<string, string>, login: GitLogin, url: string, dir: string) {
  const cx = { ...homeCx(env), cwd: dir }
  await net('remote', cx, { args: [] }, ['remote', 'add', 'origin', url])
  await net('push', cx, login, ['push', '-q', '-u', 'origin', 'HEAD'])
}
