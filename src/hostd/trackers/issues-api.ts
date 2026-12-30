// issues.api: a client's GitHub or GitLab Issues request run through this host's gh or glab login, which never leaves
// the host. Only what trackers/github.ts and trackers/gitlab.ts ask for: issues and what hangs on them, and who the login is.
import { homedir } from 'node:os'

import { netEnv } from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import { HostError, type IssueTracker, type Params, type Result } from '../../protocol.ts'

type Rule = [methods: string, path: RegExp]
const CLI: Record<IssueTracker, { exe: 'gh' | 'glab'; allow: Rule[] }> = {
  github: {
    exe: 'gh',
    allow: [
      ['GET', /^\/user$/],
      ['GET POST', /^\/repos\/[^/]+\/[^/]+\/issues$/],
      ['GET PATCH', /^\/repos\/[^/]+\/[^/]+\/issues\/\d+$/],
      ['PATCH', /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/],
      ['GET', /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/(parent|dependencies\/blocking)$/],
      ['GET POST', /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/(comments|sub_issues|dependencies\/blocked_by)$/],
      ['POST', /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/labels$/],
      ['DELETE', /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/(labels\/[^/]+|dependencies\/blocked_by\/\d+)$/],
    ],
  },
  gitlab: {
    exe: 'glab',
    allow: [
      ['GET', /^\/user$/],
      ['GET POST', /^\/projects\/[^/]+\/issues$/],
      ['GET PUT', /^\/projects\/[^/]+\/issues\/\d+$/],
      ['GET POST', /^\/projects\/[^/]+\/issues\/\d+\/(notes|links)$/],
      ['PUT', /^\/projects\/[^/]+\/issues\/\d+\/notes\/\d+$/],
      ['DELETE', /^\/projects\/[^/]+\/issues\/\d+\/links\/\d+$/],
    ],
  },
}
const LIMIT_MS = 20_000
const KEPT = /^(retry-after|x-ratelimit-(remaining|reset))$/ // the headers a port reads

function allowed(p: Params<'issues.api'>): boolean {
  const { pathname, search } = new URL(p.path, 'https://x')
  // as the server would read it: no "..", no second URL; no ":", which glab fills in from a repository
  if (pathname + search !== p.path || p.path.includes(':')) return false
  return CLI[p.tracker].allow.some(([m, re]) => m.split(' ').includes(p.method) && re.test(pathname))
}

export async function issuesApi(p: Params<'issues.api'>, env: Record<string, string>): Promise<Result<'issues.api'>> {
  const { exe } = CLI[p.tracker],
    host = new URL(p.site).hostname
  if (!allowed(p)) throw new Error(`issues.api: ${p.method} ${p.path} is not an issue request`)
  const { code, stdout, stderr } = await runFile(
    [
      ...[exe, 'api', '-i', '--hostname', host, '-X', p.method],
      ...(p.body === undefined ? [] : ['-H', 'Content-Type: application/json', '--input', '-']),
      p.path.slice(1),
    ],
    { cwd: homedir(), env: netEnv(env), timeoutMs: LIMIT_MS, ...(p.body !== undefined && { stdin: p.body }) },
  )
  if (code === 127) throw new HostError('forge', `${exe} not found on this host`)
  // "HTTP/2.0 200 OK", the headers, a blank line, the body; a refusal of the server exits 1 with the same
  const m = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(stdout),
    status = Number(m?.[1])
  if (status === 401 || (!m && /auth login|not logged in/i.test(stderr)))
    throw new HostError('forge', `${exe} is not signed in to ${host} on this host: sign in in Settings › Git`)
  if (!m)
    throw new Error(
      stderr.split('\n').find((l) => l.trim())
        || (code === null ? `${exe}: no answer within ${LIMIT_MS / 1000} s` : `${exe} api: exit ${code}`),
    )
  const headers = m[2]!.split(/\r?\n/).flatMap((l) => {
    const at = l.indexOf(':'),
      name = l.slice(0, at).toLowerCase()
    return KEPT.test(name) ? [[name, l.slice(at + 1).trim()] as const] : []
  })
  return { status, headers: Object.fromEntries(headers), body: m[3]! }
}
