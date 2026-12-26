import { useState, useEffect, useRef } from 'react'

import { toInstall } from '../../client/installs.ts'
import { kitSource } from '../../client/kit-look.ts'
import { setHostGroup, useGroups, useHostGroups } from '../../client/kit-reads.ts'
import { DOCK, dockRead, watchLoadout } from '../../client/prefs.ts'
import { type ProcView } from '../../client/procs.ts'
import { rootBlocked } from '../../client/rules-edit.ts'
import {
  loadStatus,
  loadUsage,
  readGroups,
  readKits,
  useDomainValue,
  useHostLoad,
  useViewReads,
  useTerms,
  useUp,
  loadUpdates,
  labOn,
} from '../../client/scope.ts'
import { hubOf, state } from '../../client/store.ts'
import { downText, type Client } from '../../client/types.ts'
import {
  AGENTS,
  type AgentUsage,
  type DockSettings,
  type GroupId,
  type HostInfo as Info,
  type HostSettings,
  type HostStatus,
  type HostProcs,
  type HostSystem,
  type LendStatus,
  screenSettings,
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
// The chat's agent's plan limits, and the host popup's machine, missing tools and every host's settings.
const readDock = () => {
  const file = dockRead()
  return file && 'dock' in file ? file.dock : null
}
export function useHostInfo(m: HostInfoModel) {
  const { call, client, cur, pop } = m
  // Plan limits by "host/agent" from the hosts domain, for the status bar: the chat's agent's read on switching chats
  // (hostd caches 60 s), kept live by usage notifications (client/store.ts).
  const usage = useDomainValue('hosts', (s) =>
    Object.fromEntries(
      Object.entries(s.by).flatMap(([h, e]) =>
        AGENTS.flatMap((a): [string, AgentUsage][] => (e.usage[a] ? [[`${h}/${a}`, e.usage[a]]] : [])),
      ),
    ),
  )
  const uKey = cur && `${cur.host.name}/${cur.session.agent}`
  const up = useUp(cur?.host.name)
  useEffect(() => void (cur && loadUsage(call, cur.host.name, cur.session.agent)), [uKey, up])
  // The accounts popup: every connected host's every agent, read on open.
  const accountsOpen = pop?.k === 'menu' && pop.kind === 'accounts'
  // every host's own layer as last read: read again as the popup opens and after a change there
  const lim = useViewReads(
    call,
    'settings',
    state.hosts.map((h) => h.name),
    true,
  )
  const limitHosts = Object.fromEntries(Object.entries(lim.known).map(([h, v]) => [h, v.host]))
  const [limitDock, setLimitDock] = useState<'manual' | 'auto'>('manual')
  const [dockAgents, setDockAgents] = useState<DockSettings['agents']>()
  const loadLimitDock = () => {
    const file = dockRead()
    setLimitDock(file && 'dock' in file ? (file.dock.limitMode ?? 'manual') : 'manual')
    setDockAgents(file && 'dock' in file ? file.dock.agents : undefined)
  }
  const loadLimitHost = lim.read
  useEffect(() => {
    if (!accountsOpen) return
    loadLimitDock()
    for (const h of state.hosts) if (h.connected) void loadLimitHost(h.name).catch(() => {})
  }, [accountsOpen])
  useEffect(() => {
    if (!accountsOpen) return
    for (const h of state.hosts.filter((h) => h.connected)) for (const a of AGENTS) void loadUsage(call, h.name, a)
  }, [accountsOpen])
  // its rows of every host's dock.json (chats, artifacts), read again on each change; null: it does not parse
  const [dock, setDock] = useState(readDock)
  useEffect(() => watchLoadout(() => setDock(readDock()), DOCK), [])
  const sysHost = pop?.k === 'menu' && pop.kind === 'host' ? pop.host : undefined
  // the popup's host's settings and secrets, and its hub's settings, as the popup's reads last answered
  const hub = sysHost && hubOf(sysHost)
  const pv = useViewReads(call, 'settings', [sysHost ?? '', hub || ''].filter(Boolean), true),
    ps = useViewReads(call, 'secrets', sysHost ? [sysHost] : [], true)
  const sv = sysHost ? pv.known[sysHost] : undefined,
    known = sysHost ? ps.known[sysHost] : undefined,
    hubSv = hub ? pv.known[hub] : undefined
  // the host popup's history row: the host's own retentionDays, and every host's (app; none: RETENTION_DAYS)
  const keep = sysHost && sv ? { host: sysHost, own: sv.host.retentionDays, app: sv.app?.retentionDays } : null
  // its update rule: the host's own, and its group's or every host's
  const autoUpdate = sysHost && sv ? { host: sysHost, own: sv.host.autoUpdate, app: sv.app?.autoUpdate } : null
  // its root row: the agents a root hostd would not start in bypass (rootBlocked)
  const blocked = sysHost && sv ? { host: sysHost, agents: rootBlocked(sv.host, sv.app?.env) } : null
  // The host popup's hub and MCP rows: its own servers, the app's beside them, the incomplete ones
  // (SettingsView.mcpMissing), a hub's members, a member's hub's servers; the list shown,
  // the hub action armed (a first ⏎ shows what it does, a second one does it).
  const mcp: {
    host: string
    own?: HostSettings['mcp']
    app?: HostSettings['mcp']
    missing?: Record<string, string[]>
    fromHub?: HostSettings['mcp']
    members?: NonNullable<Info['hub']>
    since?: number // the hub's hubSince
  } | null =
    sysHost && (sv || hubSv)
      ? {
          host: sysHost,
          ...(sv && { own: sv.host.mcp ?? {}, app: sv.app?.mcp ?? {}, missing: sv.mcpMissing ?? {} }),
          ...(hubSv && { fromHub: hubSv.host.mcp ?? {} }),
        }
      : null
  // The host popup's sign-in choice (an agent's CLI login or its API key): the agents' env, the host's secrets' names.
  const signin =
    sysHost && sv && known
      ? {
          host: sysHost,
          env: Object.fromEntries(AGENTS.map((a) => [a, sv.host.agents?.[a]?.env ?? {}])),
          secrets: known.map((x) => x.name),
        }
      : null
  const loadSignin = (h: string) =>
    Promise.all([pv.read(h), ps.read(h)]).then(
      () => {},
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
  // the host popup's install and update rows, from its host.status in the hosts domain (an install there reads it
  // again); none while the host is down: they act on it
  const st = useDomainValue('hosts', (s) =>
    sysHost && s.by[sysHost]?.up ? (s.by[sysHost]?.reads.status?.v ?? null) : null,
  )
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
  const terms = useTerms(sysHost, undefined) // its own terminals
  // H's popup: host.system every 5 s while open, host.procs while its rows list (client/host-domain.ts).
  const sysE = useHostLoad(sysHost ?? '', 'system', !!sysHost)
  const procE = useHostLoad(sysHost ?? '', 'procs', !!sysHost && rows.open)
  // its sandboxes, read while its popup is open and they are on
  const boxE = useHostLoad(sysHost ?? '', 'sandboxes', !!sysHost && !!sv?.host.sandbox?.on)
  const sandbox =
    sysHost && sv ? { host: sysHost, c: sv.host.sandbox, list: boxE?.sandboxes, err: boxE?.sandboxesErr } : null
  // what it runs for other hosts, read as its popup opens and after an act there
  const lends = !!sysHost && !!sv && (labOn('borrow') || !!sv.host.lend?.on)
  const [lent, setLent] = useState<{ host: string; s?: LendStatus; err?: string } | null>(null)
  const readLend = (host: string) =>
    call(host, 'lend.status', {}).then(
      (s) => setLent({ host, s }),
      (e: unknown) => setLent({ host, err: e instanceof Error ? e.message : String(e) }),
    )
  useEffect(() => void (lends && readLend(sysHost)), [lends, sysHost, sv?.host.lend])
  const lend = lends ? { ...(lent?.host === sysHost && lent), host: sysHost, read: () => readLend(sysHost) } : null
  const screen = sysHost && sv && labOn('browser') ? { host: sysHost, c: screenSettings(sv.host.screen) } : null
  // a hub's members, read while its popup is open
  const hubE = useHostLoad(sysHost ?? '', 'hub', !!state.hosts.find((h) => h.name === sysHost)?.hub?.length)
  // a host that is down: conn's own refusal, as a read of it would get
  const off = sysHost && sysE && !sysE.up ? downText(sysHost) : undefined
  const sysErr = off ?? (sysE?.systemErr || undefined)
  // host.system's facts with the live load (its own goes stale: it is read once)
  const sysNow = sysErr || !sysE?.system ? undefined : { ...sysE.system, ...sysE.load.at(-1) }
  const sys: { host: string; s?: HostSystem; err?: string } | null =
    sysHost && (sysNow || sysErr) ? { host: sysHost, s: sysNow, err: sysErr } : null
  const procErr = off ?? (procE?.procsErr || undefined)
  const procs: Procs = {
    ...rows,
    ...(sysHost
      && rows.open
      && (procE?.procs || procErr) && { host: sysHost, p: procE?.procs ?? undefined, err: procErr }),
  }
  // the host's group (its kit.status', useHostGroups) and the source's groups to pick from
  const groups = useGroups(kitSource() ?? ''),
    groupId = useHostGroups(kitSource() ?? '')[sysHost ?? '']
  useEffect(() => {
    setMcpOpen(false)
    setHubArm(false)
    setProcs((x) => ({ ...x, open: false }))
    if (!sysHost) return
    if (hub) void pv.read(hub).catch(() => {})
    void loadStatus(call, sysHost).catch(() => {})
    const src = kitSource()
    if (src) void readGroups(call, src).catch(() => {})
    void readKits(call, sysHost).catch(() => {})
    void loadUpdates(client, sysHost)
    void loadSignin(sysHost)
  }, [sysHost, again])

  return {
    usage,
    uKey,
    limitHosts,
    limitDock,
    dockAgents,
    loadLimitHost,
    loadLimitDock,
    terms,
    sys,
    missing,
    keep,
    autoUpdate,
    sandbox,
    lend,
    screen,
    // a change of the host's settings there: its answer read again
    reread: (h: string) => pv.read(h).then(() => {}),
    group: sysHost && groups && groupId ? { host: sysHost, groups, id: groupId } : null,
    setGroup: (host: string, id: GroupId) => setHostGroup(call, host, id),
    dock,
    blocked,
    signin,
    loadSignin,
    // a hub's members as the hosts domain last read them
    mcp:
      sysHost && hubE?.hub
        ? {
            ...mcp,
            host: sysHost,
            members: hubE.hub.hub ?? [],
            since: hubE.hub.hubSince,
          }
        : mcp,
    mcpOpen,
    setMcpOpen,
    hubArm,
    setHubArm,
    procs,
    setProcs,
  }
}
export type HostInfo = ReturnType<typeof useHostInfo>
