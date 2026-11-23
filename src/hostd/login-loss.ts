import type { AgentAuth, AgentKind } from '../protocol.ts'

type Login = {
  sample: number
  scope: string | undefined
  info?: AgentAuth['info']
  lostLogin?: AgentAuth['lostLogin']
  seen: boolean
}

const METHOD_FIELDS: Record<AgentKind, readonly string[]> = {
  claude: ['login', 'provider'],
  codex: ['login'],
  opencode: ['provider'],
  antigravity: ['login'],
}

// sample orders an agent's readings: a later one counts, an older one is returned as is. A cached reading comes
// again with its own sample (opencode's) and keeps the loss it showed.
export function watchLoginLoss() {
  const logins = new Map<AgentKind, Login>()
  return (agent: AgentKind, scope: string | undefined, sample: number, auth: AgentAuth, now: number): AgentAuth => {
    const last = logins.get(agent)
    const keep = (l: Login | undefined) =>
      auth.auth === 'missing' && l?.lostLogin ? { ...auth, lostLogin: l.lostLogin } : auth
    if (last && sample <= last.sample) return keep(sample === last.sample && last.scope === scope ? last : undefined)
    const prior = last?.scope === scope ? last : undefined
    const login: Login = { sample, scope, seen: prior?.seen ?? false, info: prior?.info, lostLogin: prior?.lostLogin }
    if (auth.auth === 'ok') {
      login.seen = true
      login.info = auth.info?.filter(([key]) => METHOD_FIELDS[agent].includes(key))
      login.lostLogin = undefined
    }
    if (auth.auth === 'missing' && login.seen) login.lostLogin ??= { at: now, info: login.info }
    logins.set(agent, login)
    return keep(login)
  }
}
