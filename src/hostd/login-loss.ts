import type { AgentAuth, AgentKind } from '../protocol.ts'

type Login = {
  check: number
  sample: number
  scope: string | undefined
  info?: AgentAuth['info']
  lostLogin?: AgentAuth['lostLogin']
  seen: boolean
}

const METHOD_FIELDS: Record<AgentKind, readonly string[]> = {
  claude: ['login', 'provider'],
  codex: ['login'],
  opencode: [],
  antigravity: ['login'],
}

export function watchLoginLoss() {
  const logins = new Map<AgentKind, Login>()
  return (
    agent: AgentKind,
    scope: string | undefined,
    check: number,
    auth: AgentAuth,
    now: number,
    sample = check,
  ): AgentAuth => {
    const last = logins.get(agent)
    const prior = last?.scope === scope ? last : undefined
    if (last && !prior && check < last.check) return auth
    const latest = Math.max(check, prior?.check ?? check)
    if (prior && sample <= prior.sample) {
      prior.check = latest
      return sample === prior.sample && auth.auth === 'missing' && prior.lostLogin
        ? { ...auth, lostLogin: prior.lostLogin }
        : auth
    }
    const login: Login = {
      check: latest,
      sample,
      scope,
      seen: prior?.seen ?? false,
      info: prior?.info,
      lostLogin: prior?.lostLogin,
    }
    if (auth.auth === 'ok') {
      login.seen = true
      login.info = auth.info?.filter(([key]) => METHOD_FIELDS[agent].includes(key))
      login.lostLogin = undefined
    }
    if (auth.auth === 'missing' && login.seen) login.lostLogin ??= { at: now, info: login.info }
    logins.set(agent, login)
    return auth.auth === 'missing' && login.lostLogin ? { ...auth, lostLogin: login.lostLogin } : auth
  }
}
