import { useState, useEffect, useRef } from 'react'

import { toInstall } from '../../client/installs.ts'
import { dockRead } from '../../client/prefs.ts'
import { type ProcView } from '../../client/procs.ts'
import { rootBlocked } from '../../client/rules-edit.ts'
import { loadStatus, readSettings, useDomainValue, useHostLoad } from '../../client/scope.ts'
import { hubOf, loadUpdates, state } from '../../client/store.ts'
import { downText, type Client } from '../../client/types.ts'
import {
  AGENTS,
  type AgentKind,
  type AgentUsage,
  type HostInfo as Info,
  type HostSettings,
  type HostStatus,
  type HostProcs,
  type HostSystem,
  type Style,
} from '../../protocol.ts'
import { type Nav } from './use-nav.ts'

export type Procs = {
  open: boolean
  view: ProcView
  closed: ReadonlySet<string>
  host?: string // whose p and err
  p?: HostProcs
  err?: string
}
type HostInfoModel = Pick<Nav, 'cur' | 'pop'> & { call: Client['call']; client: Client }
// The chat's agent's plan limits, and the host popup's machine, missing tools and writing style.
export function useHostInfo(m: HostInfoModel) {
  const { call, client, cur, pop } = m
  // Plan limits of the chat's agent ("host/agent"), for the status bar: fetched on switching chats (hostd
  // caches 60 s), kept live by usage notifications.
  const [usage, setUsage] = useState<Record<string, AgentUsage>>({})
  const uKey = cur && `${cur.host.name}/${cur.session.agent}`
  useEffect(() => {
    if (!cur) return
    let live = true
    call(cur.host.name, 'agent.usage', { agent: cur.session.agent }).then(
      (u) => live && setUsage((m) => ({ ...m, [uKey!]: u })),
      () => {},
    )
    return () => void (live = false)
  }, [uKey])
  // The accounts popup: every connected host's every agent, read on open.
  const accountsOpen = pop?.k === 'menu' && pop.kind === 'accounts'
  const [limitHosts, setLimitHosts] = useState<Record<string, HostSettings>>({})
  const [limitDock, setLimitDock] = useState<'manual' | 'auto'>('manual')
  const loadLimitDock = () => {
    const file = dockRead()
    setLimitDock(file && 'dock' in file ? (file.dock.limitMode ?? 'manual') : 'manual')
  }
  const loadLimitHost = (host: string) =>
    readSettings(call, host).then((v) => setLimitHosts((m) => ({ ...m, [host]: v.host })))
  useEffect(() => {
    if (!accountsOpen) return
    loadLimitDock()
    for (const h of state.hosts) if (h.connected) void loadLimitHost(h.name).catch(() => {})
  }, [accountsOpen])
  useEffect(() => {
    if (!accountsOpen) return
    for (const h of state.hosts.filter((h) => h.connected))
      for (const a of AGENTS)
        call(h.name, 'agent.usage', { agent: a }).then(
          (u) => setUsage((m) => ({ ...m, [`${h.name}/${a}`]: u })),
          () => {},
        )
  }, [accountsOpen])
  // the host popup's writing style row: the host's own (none: as on every host) and the one its chats get
  const [style, setStyle] = useState<{ host: string; own?: Style; eff: Style } | null>(null)
  // its feed row: the host's own feed (HostSettings.feed: unset on, false off, 'local' this host only)
  const [feed, setFeed] = useState<{ host: string; feed: HostSettings['feed'] } | null>(null)
  // its history row: the host's own retentionDays, and every host's (app; none: RETENTION_DAYS)
  const [keep, setKeep] = useState<{
    host: string
    own: HostSettings['retentionDays']
    app?: HostSettings['retentionDays']
  } | null>(null)
  // its root row: the agents a root hostd would not start in bypass (rootBlocked)
  const [blocked, setBlocked] = useState<{ host: string; agents: AgentKind[] } | null>(null)
  // The host popup's hub and MCP rows: its own servers, the app's beside them, the incomplete ones
  // (SettingsView.mcpMissing), a hub's members, a member's hub's servers; the list shown,
  // the hub action armed (a first ⏎ shows what it does, a second one does it).
  const [mcp, setMcp] = useState<{
    host: string
    own?: HostSettings['mcp']
    app?: HostSettings['mcp']
    missing?: Record<string, string[]>
    fromHub?: HostSettings['mcp']
    members?: NonNullable<Info['hub']>
    since?: number // the hub's hubSince
  } | null>(null)
  // The host popup's sign-in choice (an agent's CLI login or its API key): the agents' env, the host's secrets' names.
  const [signin, setSignin] = useState<{
    host: string
    env: Partial<Record<AgentKind, Record<string, string>>>
    secrets: string[]
  } | null>(null)
  const loadSignin = (h: string, alive = () => true) =>
    Promise.all([readSettings(call, h), call(h, 'secret.list', {})]).then(
      ([v, s]) =>
        alive()
        && setSignin({
          host: h,
          env: Object.fromEntries(AGENTS.map((a) => [a, v.host.agents?.[a]?.env ?? {}])),
          secrets: s.map((x) => x.name),
        }),
      () => {},
    )
  const [mcpOpen, setMcpOpen] = useState(false)
  const [hubArm, setHubArm] = useState(false)
  // The host popup's resources rows (⏎ lists them): host.procs every 2 s while listed; the view, the folded rows.
  const [rows, setProcs] = useState<Pick<Procs, 'open' | 'view' | 'closed'>>({
    open: false,
    view: 'tree',
    closed: new Set(),
  })
  const sysHost = pop?.k === 'menu' && pop.kind === 'host' ? pop.host : undefined
  // the host popup's install and update rows, from its host.status in the hosts domain (an install there reads it again)
  const st = useDomainValue('hosts', (s) => (sysHost ? (s.by[sysHost]?.status ?? null) : null))
  // an install there moves its status's tools: the popup's rows read again (not the first answer's arrival)
  const tools = st ? `${sysHost}:${Object.keys(st.tools).filter((x) => st.tools[x as keyof typeof st.tools])}` : ''
  const [again, setAgain] = useState(0)
  const was = useRef('')
  useEffect(() => {
    if (was.current && tools && was.current !== tools && was.current.startsWith(`${sysHost}:`)) setAgain((n) => n + 1)
    was.current = tools
  }, [tools])
  const missing: { host: string; tools: string[]; st: HostStatus } | null =
    sysHost && st
      ? {
          host: sysHost,
          st,
          tools: Object.keys(st.tools).filter((x) => toInstall(x, st.tools[x as keyof typeof st.tools])),
        }
      : null
  // H's popup: host.system every 5 s while open, host.procs while its rows list (client/host-domain.ts).
  const sysE = useHostLoad(sysHost ?? '', 'system', !!sysHost)
  const procE = useHostLoad(sysHost ?? '', 'procs', !!sysHost && rows.open)
  // a host that is down: conn's own refusal, as a read of it would get
  const off = sysHost && sysE && !sysE.up ? downText(sysHost) : undefined
  const sysErr = off ?? (sysE?.systemErr || undefined)
  const sysNow = sysErr ? undefined : sysE?.system.at(-1)
  const sys: { host: string; s?: HostSystem; err?: string } | null =
    sysHost && (sysNow || sysErr) ? { host: sysHost, s: sysNow, err: sysErr } : null
  const procErr = off ?? (procE?.procsErr || undefined)
  const procs: Procs = {
    ...rows,
    ...(sysHost
      && rows.open
      && (procE?.procs || procErr) && { host: sysHost, p: procE?.procs ?? undefined, err: procErr }),
  }
  useEffect(() => {
    setMcpOpen(false)
    setHubArm(false)
    setProcs((x) => ({ ...x, open: false }))
    if (!sysHost) return void setMcp(null)
    const put = (x: Omit<NonNullable<typeof mcp>, 'host'>) =>
      setMcp((m) => ({ ...(m?.host === sysHost ? m : {}), host: sysHost, ...x }))
    let on = true // a reply after the popup closed or moved on is dropped
    const hub = hubOf(sysHost)
    if (hub)
      void readSettings(call, hub).then(
        (v) => on && put({ fromHub: v.host.mcp ?? {} }),
        () => {},
      )
    const load = () =>
      state.hosts.find((h) => h.name === sysHost)?.hub?.length
      && void call(sysHost, 'host.info', {}).then(
        (i) => on && put({ members: i.hub ?? [], since: i.hubSince }),
        () => {},
      )
    void load()
    const id = setInterval(load, 5000)
    void loadStatus(call, sysHost).catch(() => {})
    void loadUpdates(client, sysHost)
    void loadSignin(sysHost, () => on)
    void readSettings(call, sysHost).then(
      (v) =>
        on
        && (setStyle({ host: sysHost, own: v.host.style, eff: v.effective.style ?? 'askrubberduck' }),
        setKeep({ host: sysHost, own: v.host.retentionDays, app: v.app?.retentionDays }),
        setFeed({ host: sysHost, feed: v.host.feed }),
        setBlocked({ host: sysHost, agents: rootBlocked(v.host) }),
        put({ own: v.host.mcp ?? {}, app: v.app?.mcp ?? {}, missing: v.mcpMissing ?? {} })),
      () => {},
    )
    return () => ((on = false), clearInterval(id))
  }, [sysHost, again])
  useEffect(
    () => client.on((u) => void (u.type === 'usage' && setUsage((m) => ({ ...m, [`${u.host}/${u.agent}`]: u.usage })))),
    [],
  )

  return {
    usage,
    setUsage,
    uKey,
    limitHosts,
    limitDock,
    loadLimitHost,
    loadLimitDock,
    sys,
    missing,
    style,
    setStyle,
    keep,
    setKeep,
    feed,
    setFeed,
    blocked,
    setBlocked,
    signin,
    loadSignin,
    mcp,
    mcpOpen,
    setMcpOpen,
    hubArm,
    setHubArm,
    procs,
    setProcs,
  }
}
export type HostInfo = ReturnType<typeof useHostInfo>
