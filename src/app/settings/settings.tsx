/** @jsxImportSource react */
// Settings screen (⌘,): full screen. On the left search and pages in groups: app (this browser, every host), agents,
// work, projects (one row per repo across hosts, sidebar.ts's groups; a page in tabs, SUBS, a copy picked in its head),
// hosts (one page each, in tabs: overview, ssh, behaviour; the host groups under their list; then the hub) and
// access. Per-host pages (PER_HOST) show a row per host (HOST_ROWS, an All hosts form above on APP_ROWS); a pick never switches the app's
// current host. Factory edits the app layer, its hosts' slots each host's. Atomic values (segments,
// radios, one-line fields on blur/Enter) save at once with a small saved/failed mark; composite edits (env tables,
// scripts, local overrides) collect in a draft with a dirty footer (⌘S / Discard). Saves send a JSON merge patch from
// the loaded copy to the edited one; hostd validates and its error shows inline. App prefs live in this browser only,
// except the loadout (shared-prefs.ts); groups and pins are serve's state.db's (shared.ts).
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import { acpAll, acpName } from '../../client/agents/acp.ts'
import { loginName, type LoginKind } from '../../client/agents/native.ts'
import type { Feedback } from '../../client/feedback.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { readSettings } from '../../client/scope.ts'
import { currentHost, groups, originOf, type Group } from '../../client/sidebar.ts'
import { connectedHosts, dockWaits, key, state } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import { MAX_SLOTS } from '../../lib/client-choices.ts'
import { type AcpId, AGENTS, FORGE_CLIS, type Project, type ToolStatus } from '../../protocol.ts'
import { AgentsPage, type AgentTab } from '../agents/agents.tsx'
import { Loadout } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import { DevicesPage } from '../hosts/devices.tsx'
import { kbd, keyChar } from '../keys.ts'
import type { SettingsLink } from '../overlay.ts'
import { usePhone } from '../phone/phone.tsx'
import { prefs } from '../prefs.ts'
import { lab, loadout, offHosts } from '../shared-prefs.ts'
import { isRemote } from '../tauri.ts'
import { Icon, type IconName } from '../ui/icons.tsx'
import { Seg, Select, type MenuItems } from '../ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Tab, Tabs } from '../ui/ui.tsx'
import { GeneralPage, LabRow, NotificationsPage, AppearancePage } from './app.tsx'
import { ArchivePage } from './archive.tsx'
import { ArtifactsPage, ProjectOverrides } from './artifacts.tsx'
import { AutoUpdateRow } from './auto-update.tsx'
import { DockBanner, useDock } from './dock.tsx'
import { EnvTab } from './env.tsx'
import { HostsPage, ProjectsPage } from './fleet.tsx'
import { ForgeSignin, ForgeTokens } from './forges.tsx'
import { GroupsPage } from './groups.tsx'
import { BoxesPage } from './host-boxes.tsx'
import { FactoryPage } from './host-factory.tsx'
import { McpPage } from './host-mcp.tsx'
import { ConnectionPage, GitPage, HostWarning, hostTabOf, OverviewTab, type HostTab } from './host.tsx'
import { HubPage } from './hub.tsx'
import { Ctx, HostRows, Sec } from './kit.tsx'
import { KitsPage } from './kits.tsx'
import { PermFlow, PermissionsPage, usePermSummaries } from './permissions.tsx'
import { PoolHosts } from './pool.tsx'
import { ProjectPage, SUBS, subOf, type Sub } from './project.tsx'
import { ScreenPage } from './screen.tsx'
import { GIT_HOST_TERMS, HOST_TERMS, SUB_TERMS, TERMS } from './search.ts'
import { SubchatsPage } from './subchats.tsx'
import { Trackers, type TicketsApi } from './trackers.tsx'
import { EnvAll } from './vault.tsx'

// The nav's groups, in its order (the design's settings-all): the fleet's projects and hosts one item each, a table.
const PERSONAL = ['general', 'appearance', 'notifications', 'remote'] as const
const AGENTS_PAGES = ['agents', 'models', 'subchats', 'permissions', 'mcp'] as const
const WORK = ['git', 'trackers', 'factory', 'board', 'artifacts', 'screen', 'boxes'] as const
const FLEET = ['projects', 'hosts', 'hub', 'env', 'kits', 'archive'] as const
const PAGES = [...PERSONAL, ...AGENTS_PAGES, ...WORK, ...FLEET]
// Pages in testing: a tag on their nav item (the human's, 2026-11-22); Factory experimental, the rest beta.
const BETA: readonly string[] = ['artifacts', 'screen', 'boxes']
const EXPERIMENTAL: readonly string[] = ['factory']
export type PageK = (typeof PAGES)[number]
// Pages of each host's data.
const PER_HOST: readonly PageK[] = ['agents', 'env', 'permissions', 'subchats', 'git', 'screen', 'boxes']
// Per-host pages in layout A: no host picker, every host a row (HostRows); APP_ROWS' app-layer form above them.
const HOST_ROWS: readonly Page['k'][] = ['permissions', 'subchats', 'git', 'screen', 'boxes']
const APP_ROWS: readonly Page['k'][] = ['permissions', 'subchats', 'git']
// Factory only with the "factory" lab. A paired phone has
// every page but the Mac's own (archive, remote) and the hub's (serve --remote's REMOTE_DENIED); no form of
// the app layer (dock.json is the Mac's file).
const REMOTE_OFF: readonly PageK[] = ['hub', 'archive', 'remote']
// A page of a host's (per host, or its models): none while every host is off.
const shown = (ks: readonly PageK[]) =>
  ks.filter(
    (k) =>
      !(isRemote && REMOTE_OFF.includes(k))
      && (k !== 'factory' || lab('factory'))
      && (!!state.hosts.length || (k !== 'models' && k !== 'factory' && !PER_HOST.includes(k))),
  )
// A host's tabs: no ssh for local (no ssh config) or on a phone (the Mac's file).
const tabsOf = (host: string): HostTab[] =>
  host === 'local' || isRemote ? ['overview', 'env'] : ['overview', 'ssh', 'env']
// The deep-link vocabulary main.tsx uses: a page, a host's, or a project's ("host/projectId", its repo's page on that
// host; sec: the tab holding that section, else Overview).
export type SettingsTab = PageK | 'host' | 'project'
// The repositories: the sidebar's project groups, in its order; a project without an origin is its host's own.
const repoRows = () => groups(state.hosts)
const repoName = (g: Group) => (originOf(g) ? g.name : `${g.name} · ${g.on[0]!.h.name}`)
// A repo's copy: its host, with its path when the host has two clones of it.
const copyName = (g: Group, o: Group['on'][number]) =>
  g.on.filter((x) => x.h === o.h).length > 1 ? `${o.h.name} · ${o.p.path}` : o.h.name
const ICON = {
  general: 'settings',
  projects: 'folder',
  hosts: 'server',
  appearance: 'eye',
  notifications: 'bell',
  models: 'brain',
  trackers: 'listChecks',
  hub: 'layers',
  board: 'board',
  artifacts: 'file',
  screen: 'globe',
  boxes: 'box',
  kits: 'puzzle',
  archive: 'archive',
  remote: 'phone',
  agents: 'terminal',
  env: 'key',
  permissions: 'shieldCheck',
  subchats: 'messageSquare',
  mcp: 'plug',
  git: 'gitBranch',
  factory: 'zap',
} as const
const pageTitle = (k: PageK) => t(`settings.page.${k}`)
type Page = { k: PageK } | { k: 'repo'; key: string; id: Project['id']; sub: Sub } | { k: 'host'; tab: HostTab }

const hostOf = ({ host, project: pk }: SettingsLink) => {
  const want = pk ? pk.slice(0, pk.indexOf('/')) : host
  return state.hosts.some((h) => h.name === want) ? want! : (state.hosts[0]?.name ?? '') // '': none (all off)
}
const pageOf = ({ tab, project: pk, sec }: SettingsLink): Page => {
  if (isRemote && REMOTE_OFF.includes(tab as PageK)) return { k: 'general' }
  if (tab === 'host') return { k: 'host', tab: hostTabOf(sec) }
  if (tab !== 'project') return { k: tab }
  const g = repoRows().find((x) => x.on.some((o) => key(o.h.name, o.p.id) === pk))
  return g
    ? { k: 'repo', key: g.key, id: g.on.find((o) => key(o.h.name, o.p.id) === pk)!.p.id, sub: subOf(sec) }
    : { k: 'general' }
}

export function Settings({
  client,
  tickets,
  init,
  close,
  login,
  logout,
  install,
  kitTerm,
  kitAgent,
  toAccounts,
  addHost,
  feedback,
  reconnect,
  openFile,
  fileItems,
}: {
  client: WsClient
  tickets: TicketsApi
  init: SettingsLink // a new one while open: the screen goes there
  close: () => void
  login: (host: string, kind: LoginKind | AcpId, device?: boolean, target?: string) => void // target: an agent's provider
  logout: (host: string, kind: LoginKind, target?: string) => void
  install: (host: string, tool: Updatable, up?: { via?: ToolStatus['via'] }) => void
  kitTerm?: (host: string, kit: string, tool: string, argv: string[]) => void // a kit tool's install that wants a password
  kitAgent?: Parameters<typeof KitsPage>[0]['agent']
  toAccounts?: () => void // the Usage page's accounts and limits
  addHost: () => void
  feedback: (kind: Feedback) => void
  reconnect: (host: string) => void
  openFile: (host: string, path: string) => void // an agent's settings file or the app's (About), in the user's editor
  fileItems: (host: string, path: string) => MenuItems
}) {
  const [host, setHost] = useState(() => hostOf(init))
  const [page, setPage] = useState(() => pageOf(init))
  // HOST_ROWS pages and Agents: the host whose row is open. A page opens with none; only a link to a host's row opens one.
  const [openHost, setOpenHost] = useState<string | null>(null)
  const sums = usePermSummaries(client, state.hosts, page.k === 'permissions')
  const [modelsHost, setModelsHost] = useState('') // the Models page's host select; '': all
  const [subTab, setSubTab] = useState<string | undefined>(undefined)
  const [agent, setAgent] = useState<AgentTab>(init.agent ?? 'claude') // the open tab on Agents
  const dockFile = useDock(client),
    file = dockFile.file
  const [q, setQ] = useState('')
  const [hit, setHit] = useState(0)
  const byKey = useRef(false) // the arrows moved the hit: it scrolls into view, one under the pointer never does
  // a phone: the nav list fills the screen, a pick opens its page, the head's back goes to the list
  const phone = usePhone()
  const [listing, setListing] = useState(() => init.tab === 'general')
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const [rmOff, setRmOff] = useState<string | null>(null) // an off host's Remove, asked
  const [foot, setFoot] = useState<HTMLDivElement | null>(null)
  const save = useRef<(() => void) | null>(null) // the open draft's (Dirty)
  const sec = useRef(init.sec)
  const row = useRef(init.row && init.host) // the first page's alone
  useEffect(() => void (row.current = undefined), [])
  const search = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const guard = (go: () => void) => (dirty ? setLeaving(() => go) : go())
  const pickAgent = (a: AgentTab) => a !== agent && guard(() => setAgent(a)) // the draft is the open agent's
  // A section scrolls into view as it mounts (useSecRef). One on the page that shows already scrolls here, after the
  // render (a phone's list still covers the page before it).
  const toSec = () => {
    const id = sec.current
    sec.current = undefined
    if (id) setTimeout(() => body.current?.querySelector?.(`[id="sec-${id}"]`)?.scrollIntoView())
  }
  const go = (to: Page, toHost = host, a?: AgentTab, row?: string, nextSub?: string) => {
    if (JSON.stringify(to) === JSON.stringify(page) && toHost === host) {
      toSec()
      if (nextSub) setSubTab(nextSub)
      return HOST_ROWS.includes(to.k) && row && openHost !== row ? guard(() => setOpenHost(row)) : a && pickAgent(a)
    }
    // another tab of the same copy: its draft is one for all of them, kept
    if (to.k === 'repo' && page.k === 'repo' && to.key === page.key && to.id === page.id && toHost === host)
      return (setLeaving(null), setPage(to))
    guard(() => {
      setPage(to)
      setHost(toHost)
      setOpenHost(row ?? null)
      setSubTab(nextSub)
      if (a) setAgent(a)
      setLeaving(null)
    })
  }
  const link = JSON.stringify(init),
    at = useRef(link)
  useEffect(() => {
    if (at.current === link) return
    at.current = link
    sec.current = init.sec
    setListing(false)
    go(pageOf(init), hostOf(init), init.agent)
  }, [link])
  const hostEnv = (to: string) => go({ k: 'host', tab: 'env' }, to) // that host's own values
  const leave = () => {
    const f = leaving
    setLeaving(null)
    setDirty(false)
    f?.()
  }

  // The screen takes the keys: what was focused behind it (the composer) would get them (main.tsx makes it inert).
  useEffect(() => {
    if (search.current && !document.querySelector('.modal')) search.current.focus() // a dialog opened over it keeps them
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.defaultPrevented || el.closest?.('.menu')) return
      const mod = e.metaKey || e.ctrlKey
      const k = keyChar(e) // as main.tsx's keys: any layout
      if (mod && k === ',') return (e.preventDefault(), guard(close)) // ⌘, toggles the screen
      if (mod && k === 'f') return (e.preventDefault(), search.current?.focus(), search.current?.select())
      if (mod && k === 's') return (e.preventDefault(), save.current?.()) // never the browser's Save Page
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (leaving) setLeaving(null)
      else if (el === search.current && q) setQ('')
      else guard(close)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const h = state.hosts.find((x) => x.name === host)
  const repos = repoRows()
  const repo = page.k === 'repo' ? repos.find((g) => g.key === page.key) : undefined
  const proj = page.k === 'repo' ? repo?.on.find((o) => o.h.name === host && o.p.id === page.id)?.p : undefined
  const cur = currentHost(state.hosts, undefined, prefs().host)?.name ?? 'local' // the app's, as main.tsx's
  const perHost = page.k !== 'repo' && page.k !== 'host' && PER_HOST.includes(page.k)
  // The app layer's save: the layer saved; a host its push missed, a notice (it reads the old layer till its next connect).
  const saveDock = dockFile.save
  const appLayer = page.k === 'factory' && !isRemote ? saveDock : undefined
  // The forms of dock.json's layers (the app's, a repository's): its own; while it does not parse, the app layer's pages
  // locked showing none, a repository's layer locked on its page (the copy's own settings stay editable).
  const onFile =
    !!appLayer
    || page.k === 'repo'
    || page.k === 'archive'
    || page.k === 'agents'
    || page.k === 'hosts'
    || page.k === 'mcp'
    || page.k === 'env'
    || ((page.k === 'artifacts' || page.k === 'board') && lab(page.k))
    || APP_ROWS.includes(page.k)
  const bad = !!file && 'error' in file
  const locked = bad || (!!file && 'copy' in file) // a moved panel's copy: shown, not edited
  const layer = file && 'dock' in file ? file.dock : bad ? {} : undefined
  const upHosts = connectedHosts()
  const own = page.k === 'repo' || page.k === 'host' // the host's own settings wait for it; the app layer's take edits
  const hostPage = page.k === 'repo' || page.k === 'host' || page.k === 'factory' || perHost
  const gone =
    hostPage
    && ((HOST_ROWS.includes(page.k) ? !state.hosts.length : !h)
      || (page.k === 'repo' && !proj)
      || (page.k === 'factory' && !lab('factory')))
  // HOST_ROWS' app-layer form reads a connected host's settings: the screen's, else any up
  const appH = h?.connected ? h : (state.hosts.find((x) => x.connected) ?? h)
  // its page unmounted with the draft: a data loss, so it stays until closed
  useEffect(
    () => void (gone && dirty && notify(t('settings.lost'), 'error', { cause: `settings:${host}/${page.k}` })),
    [gone],
  )
  // A repo's page opens on its copy on the screen's host, else on its first host's, on its Overview tab.
  const toRepo = (g: Group) => {
    const o = g.on.find((x) => x.h.name === host) ?? g.on[0]!
    return [{ k: 'repo', key: g.key, id: o.p.id, sub: 'overview' } as Page, o.h.name] as const
  }
  const overrides = (of: 'feed' | 'artifacts') => (
    <ProjectOverrides
      key={of}
      of={of}
      client={client}
      groups={repos}
      dock={bad ? undefined : layer}
      ready={isRemote || !!file}
      repoName={repoName}
      copyName={copyName}
      open={(g, o) => go({ k: 'repo', key: g.key, id: o.p.id, sub: 'chats' }, o.h.name)}
    />
  )
  const subs = (Object.keys(SUBS) as Sub[]).filter((x) => x !== 'factory' || lab('factory'))
  const sub = page.k === 'repo' && subs.includes(page.sub) ? page.sub : 'overview'
  // Every page, a per-host one of every host, for search; a pick switches the host.
  // only: matched on its terms alone, not its path (a project's tab: its repo's name and its title match the copy's
  // own entry, its Overview, once).
  // sec: the section a pick scrolls to. row: a host's own entry on a host-rows page, a pick opens that host's row.
  const all: {
    page: Page
    host: string
    agent?: AgentTab
    sec?: string
    sub?: string
    path: string
    terms: string
    only?: boolean
    row?: boolean
  }[] = [
    // Environment: one shared page; each host's own values are its tab, listed through tabsOf
    ...shown(PAGES)
      .filter((k) => k !== 'agents') // one entry an agent and host, below
      .map((k) => ({ page: { k } as Page, host, path: pageTitle(k), terms: TERMS[k]().join(' ') })),
    ...shown(['archive']).map((k) => ({
      page: { k } as Page,
      host,
      sub: 'retention',
      path: `${pageTitle(k)} › ${t('archive.keepAll')}`,
      terms: `${t('archive.keepAll')} ${t('archive.history')} ${t('archive.workspaces')} ${t('archive.checkpoints')} retention checkpoints`,
      only: true,
    })),
    ...shown(['env']).map((k) => ({
      page: { k } as Page,
      host,
      sub: 'files',
      path: `${pageTitle(k)} › ${t('vault.files')}`,
      terms: `${t('vault.files')} vault file files`,
      only: true,
    })),
    // Git's forge CLIs' sign-in: one table each for every host, so one entry each, not one in each host's Git
    ...shown(['git']).flatMap((k) =>
      FORGE_CLIS.map((cli) => ({
        page: { k } as Page,
        host,
        sec: cli,
        path: `${pageTitle(k)} › ${loginName(cli)}`,
        terms: `${loginName(cli).toLowerCase()} ${cli} login ${t('agents.signin')}`,
        only: true,
      })),
    ),
    ...shown(['agents']).map(() => ({
      page: { k: 'agents' } as Page,
      host,
      agent: 'typesafe' as AgentTab,
      path: `${pageTitle('agents')} › TypeSafe`,
      terms: 'typesafe',
    })),
    ...shown(['agents']).flatMap(() =>
      acpAll().map((a) => ({
        page: { k: 'agents' } as Page,
        host,
        agent: a as AgentTab,
        path: `${pageTitle('agents')} › ${acpName(a)}`,
        terms: 'acp',
      })),
    ),
    ...state.hosts.flatMap((x) => [
      ...AGENTS.map((a) => ({
        page: { k: 'agents' } as Page,
        host: x.name,
        agent: a as AgentTab,
        path: `${pageTitle('agents')} › ${AGENT_NAME[a]} · ${x.name}`,
        terms: TERMS.agents().join(' '),
      })),
      ...shown(PER_HOST)
        .filter((k) => k !== 'agents' && k !== 'env')
        .map((k) => ({
          page: { k } as Page,
          host: x.name,
          row: true,
          path: `${pageTitle(k)} · ${x.name}`,
          terms: (k === 'git' ? GIT_HOST_TERMS() : TERMS[k]()).join(' '),
        })),
      ...tabsOf(x.name).map((tab) => ({
        page: { k: 'host', tab } satisfies Page,
        host: x.name,
        path: `${x.name} › ${t(`settings.hostTab.${tab}`)}`,
        terms: HOST_TERMS[tab]().join(' '),
      })),
    ]),
    ...repos.flatMap((g) =>
      g.on.flatMap((o) => {
        const copy = originOf(g) ? ` · ${copyName(g, o)}` : ''
        return [
          {
            page: { k: 'repo', key: g.key, id: o.p.id, sub: 'overview' } as Page,
            host: o.h.name,
            path: `${repoName(g)}${copy}`,
            terms: SUB_TERMS.overview().join(' '),
          },
          ...subs.slice(1).map((sub) => ({
            page: { k: 'repo', key: g.key, id: o.p.id, sub } as Page,
            host: o.h.name,
            path: `${repoName(g)} › ${t(`settings.repo.${sub}`)}${copy}`,
            terms: SUB_TERMS[sub]().join(' '),
            only: true,
          })),
        ]
      }),
    ),
  ]
  const ql = q.trim().toLowerCase()
  // A title that starts with the query comes first, then one that holds it, then a match in the terms alone.
  const rank = (x: (typeof all)[number]) => {
    const i = x.path.toLowerCase().indexOf(ql)
    return i < 0 ? 2 : i && 1
  }
  const found = ql
    ? all
        .filter((x) => (x.only ? x.terms : `${x.path} ${x.terms}`).toLowerCase().includes(ql))
        .sort((a, b) => rank(a) - rank(b))
    : []
  const pick = (x: (typeof all)[number]) => (
    setListing(false),
    x.sec && (sec.current = x.sec),
    go(x.page, x.host, x.agent, x.row ? x.host : undefined, x.sub),
    setQ('')
  )
  const navBtn = (
    key: string,
    on: boolean,
    to: Page,
    toHost: string,
    icon: IconName | null,
    label: ReactNode,
    meta: ReactNode,
  ) => (
    <button
      key={key}
      className={`nav-it${on ? ' on' : ''}`}
      aria-current={on ? 'page' : undefined}
      onClick={() => (go(to, toHost), setListing(false))}
    >
      <span className="lead">
        {icon && (
          <span className="ic-slot">
            <Icon
              name={icon}
              size={14}
            />
          </span>
        )}
        {label}
      </span>
      {meta && <span className="meta">{meta}</span>}
    </button>
  )
  // A nav item's meta: the fleet's counts, else a page in testing's tag.
  const metaOf = (k: PageK) =>
    k === 'projects'
      ? String(repos.length)
      : k === 'hosts'
        ? String(state.hosts.length)
        : BETA.includes(k)
          ? t('settings.beta')
          : EXPERIMENTAL.includes(k)
            ? t('settings.experimental')
            : null
  const items = (ks: readonly PageK[]) =>
    shown(ks).map((k) => {
      const meta = metaOf(k)
      return navBtn(
        k,
        page.k === k || (k === 'projects' && page.k === 'repo') || (k === 'hosts' && page.k === 'host'),
        { k },
        host,
        ICON[k],
        <span
          className="trunc"
          title={pageTitle(k)}
        >
          {pageTitle(k)}
        </span>,
        meta,
      )
    })
  const group = (title: string, ks: readonly PageK[]) =>
    shown(ks).length > 0 && (
      <div
        key={title}
        className="rail-group"
      >
        <div className="rail-lbl">{title}</div>
        {items(ks)}
      </div>
    )
  const title =
    page.k === 'repo' ? (
      repo && <span className="mono">{repoName(repo)}</span>
    ) : page.k === 'host' ? (
      <span className="mono">{host}</span>
    ) : (
      pageTitle(page.k)
    )
  // A project's copies, the open one, and the switch to another (the draft asked about first), on the open tab.
  const copies = repo?.on.map((o) => ({ value: key(o.h.name, o.p.id), label: copyName(repo, o) })) ?? []
  const copyKey = proj ? key(host, proj.id) : ''
  const toCopy = (k: string) => {
    const o = repo?.on.find((x) => key(x.h.name, x.p.id) === k)
    if (repo && o) go({ k: 'repo', key: repo.key, id: o.p.id, sub }, o.h.name)
  }
  // A host's open tab; ssh: the Mac's ssh config, none for local or on a phone.
  const hostTabs = tabsOf(host)
  const hostTab = page.k === 'host' && hostTabs.includes(page.tab) ? page.tab : 'overview'

  return (
    <div
      className={`settings settings-screen${phone && listing ? ' listing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('settings.title')}
    >
      <nav
        className="rail settings-nav"
        data-tauri-drag-region
      >
        <div className="rail-head">
          <button
            type="button"
            className="btn ghost sm back"
            onClick={() => guard(close)}
          >
            <Icon
              name="arrowLeft"
              size={14}
            />
            <span>{t('settings.title')}</span>
          </button>
          <kbd>Esc</kbd>
        </div>
        <div className="rail-search">
          <input
            ref={search}
            className="input"
            type="search"
            placeholder={phone ? t('settings.search') : `${t('settings.search')} (${kbd('f')})`}
            value={q}
            spellCheck={false}
            onChange={(e) => (setQ(e.target.value), setHit(0))}
            onKeyDown={(e) => {
              if (!found.length) return
              if (e.key === 'ArrowDown')
                return (e.preventDefault(), (byKey.current = true), setHit((i) => (i + 1) % found.length))
              if (e.key === 'ArrowUp')
                return (
                  e.preventDefault(), (byKey.current = true), setHit((i) => (i - 1 + found.length) % found.length)
                )
              if (e.key === 'Enter') return (e.preventDefault(), pick(found[Math.min(hit, found.length - 1)]!))
            }}
          />
        </div>
        <div className="rail-scroll">
          {ql ? (
            <div className="rail-group found">
              {found.map((x, i) => (
                <button
                  key={JSON.stringify([x.page, x.host, x.agent, x.sec, x.sub, x.path])}
                  ref={i === hit && byKey.current ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                  className={`nav-it${i === Math.min(hit, found.length - 1) ? ' is-hover' : ''}`}
                  // a real move only: the list that the arrows scroll under a still pointer keeps the hit
                  onMouseMove={(e) => (e.movementX || e.movementY) && ((byKey.current = false), setHit(i))}
                  onClick={() => pick(x)}
                >
                  <span className="trunc">{x.path}</span>
                </button>
              ))}
              {!found.length && <Empty>{t('settings.searchEmpty')}</Empty>}
            </div>
          ) : (
            <>
              {group(t('settings.group.personal'), PERSONAL)}
              {group(t('settings.group.agents'), AGENTS_PAGES)}
              {group(t('settings.group.work'), WORK)}
              {group(t('settings.group.fleet'), FLEET)}
            </>
          )}
        </div>
      </nav>
      <main className="settings-main">
        <div
          className="topbar"
          data-tauri-drag-region
        >
          {phone && (
            <IconButton
              icon="arrowLeft"
              label={t('settings.title')}
              onClick={() => setListing(true)}
            />
          )}
          <h1 className="title trunc grow">{title}</h1>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={() => guard(close)}
          />
        </div>
        <Ctx.Provider
          value={{
            foot,
            dirty,
            setDirty,
            save,
            leaving: !!leaving,
            stay: () => setLeaving(null),
            leave,
            sec,
            guard,
            copy: !!file && 'copy' in file,
          }}
        >
          <div
            ref={body}
            className="settings-body"
          >
            {repo && page.k === 'repo' && (
              <div className="info-strip flex-wrap">
                <span className="mono">
                  <b>{originOf(repo) ?? proj?.path}</b>
                  {originOf(repo) ? proj && ` · ${proj.path}` : ` · ${t('settings.repo.noOrigin')}`}
                </span>
                <span className="hstack gap-2 ml-auto">
                  {repo.on.length > 1 && <span className="muted">{t('settings.repo.copy')}</span>}
                  {repo.on.length > 3 ? (
                    <Select
                      label={t('settings.repo.copy')}
                      value={copyKey}
                      onChange={toCopy}
                      options={[...(!proj ? [{ value: '', label: '' }] : []), ...copies]}
                    />
                  ) : repo.on.length > 1 ? (
                    <Seg
                      name="copy"
                      label={t('settings.repo.copy')}
                      value={copyKey}
                      onChange={toCopy}
                      options={copies}
                    />
                  ) : (
                    <span className="muted mono">{copyName(repo, repo.on[0]!)}</span>
                  )}
                </span>
              </div>
            )}
            {page.k === 'repo' && proj && (
              <Tabs label={t('settings.repo.tabs')}>
                {subs.map((x) => (
                  <Tab
                    key={`s/${x}`}
                    on={x === sub}
                    onClick={() => go({ ...page, sub: x })}
                  >
                    {t(`settings.repo.${x}`)}
                  </Tab>
                ))}
              </Tabs>
            )}
            {onFile && file && (
              <DockBanner
                file={file}
                takes={dockFile.takes}
                take={dockFile.take}
              />
            )}
            {onFile && dockWaits() && (
              <div className="banner warn">{t('settings.dockWaits', { hub: dockWaits()! })}</div>
            )}
            {hostPage && h && !h.connected && !HOST_ROWS.includes(page.k) && page.k !== 'agents' && (
              <div className="banner warn">
                <span className="grow">
                  {h.downSince
                    ? t(own ? 'settings.repo.quiet' : 'settings.quiet', {
                        host,
                        at: fmtTime(h.downSince),
                      })
                    : t(own ? 'settings.repo.offline' : 'settings.offline', { host })}
                  {h.error ? `\n${h.error}` : ''}
                </span>
                {(page.k === 'repo' || (page.k === 'host' && hostTab !== 'ssh')) && hostTabs.includes('ssh') && (
                  <button
                    className={page.k === 'repo' ? 'btn sm' : 'btn'}
                    onClick={() => go({ k: 'host', tab: 'ssh' })}
                  >
                    {t(page.k === 'repo' ? 'settings.repo.toSsh' : 'settings.toSsh')}
                  </button>
                )}
                <button
                  className={page.k === 'repo' ? 'btn sm' : 'btn'}
                  onClick={() => reconnect(host)}
                >
                  {t(page.k === 'repo' ? 'settings.repo.connect' : 'menu.reconnect')}
                </button>
              </div>
            )}
            {page.k === 'general' && (
              <GeneralPage
                openFile={(path) => openFile('local', path)}
                push={isRemote ? client.push : undefined}
                checkUpdate={client.checkUpdate}
                feedback={feedback}
              />
            )}
            {page.k === 'notifications' && <NotificationsPage push={isRemote ? client.push : undefined} />}
            {page.k === 'appearance' && <AppearancePage />}
            {page.k === 'trackers' && (
              <Trackers
                api={tickets}
                client={client}
              />
            )}
            {page.k === 'projects' && (
              <ProjectsPage
                repos={repos}
                repoName={repoName}
                layer={layer}
                open={(g) => go(...toRepo(g))}
              />
            )}
            {page.k === 'hosts' && (
              <>
                <HostsPage
                  call={client.call}
                  hosts={state.hosts}
                  off={isRemote ? [] : offHosts()}
                  cur={cur}
                  open={(x) => go({ k: 'host', tab: 'overview' }, x)}
                  add={isRemote ? undefined : () => guard(addHost)}
                  enable={(x) => void client.enableHost(x, true).catch(notify)}
                  remove={setRmOff}
                />
                {rmOff && (
                  <ConfirmDialog
                    text={t('confirm.removeHostOff', { name: rmOff })}
                    act={() => client.removeHost(rmOff).catch(notify)}
                    close={() => setRmOff(null)}
                  />
                )}
                {!isRemote && (
                  <AutoUpdateRow
                    own={layer?.autoUpdate}
                    disabled={locked || !layer}
                    save={(autoUpdate) => saveDock({ autoUpdate })}
                  />
                )}
                <GroupsPage
                  client={client}
                  dock={layer}
                  toEnv={() => go({ k: 'env' })}
                />
              </>
            )}
            {page.k === 'board' && (
              <>
                <LabRow lab="board" />
                {lab('board') && overrides('feed')}
              </>
            )}
            {page.k === 'artifacts' && (
              <ArtifactsPage
                dock={layer}
                save={isRemote ? undefined : saveDock}
                bad={locked}
              >
                {overrides('artifacts')}
              </ArtifactsPage>
            )}
            {page.k === 'hub' && (
              <HubPage
                api={client.hub}
                call={(...x) => client.call(...x)}
                toTrackers={() => ((sec.current = 'trackerAgents'), go({ k: 'trackers' }))}
                toMcp={() => go({ k: 'mcp' })}
              />
            )}
            {page.k === 'mcp' && (
              <McpPage
                client={client}
                copy={locked}
              />
            )}
            {page.k === 'kits' && (
              <KitsPage
                client={client}
                term={isRemote ? undefined : kitTerm}
                agent={kitAgent}
                settings={{
                  toModels: () => go({ k: 'models' }),
                }}
                toHub={() => go({ k: 'hub' })}
              />
            )}
            {page.k === 'archive' && file && (
              <fieldset
                className="host-page"
                disabled={locked}
              >
                <ArchivePage
                  client={client}
                  dock={layer}
                  save={saveDock}
                  initSub={subTab === 'retention' ? 'retention' : undefined}
                />
              </fieldset>
            )}
            {page.k === 'remote' && shown(['remote']).length > 0 && (
              <DevicesPage
                api={client.devices}
                hosts={client
                  .hosts()
                  .filter((h) => h.name !== 'local' && h.connected)
                  .map((h) => h.name)}
              />
            )}
            {page.k === 'models' && (
              <>
                <div className="models-head">
                  <b>{t('loadout.tab', { n: loadout().length, max: MAX_SLOTS })}</b>
                  {upHosts.length > 1 && (
                    <Select
                      label={t('agents.col.host')}
                      name="models-host"
                      value={modelsHost}
                      onChange={setModelsHost}
                      options={[
                        { value: '', label: t('settings.allHosts') },
                        ...upHosts.map((x) => ({ value: x, label: x })),
                      ]}
                    />
                  )}
                </div>
                {state.hosts.length > 0 && (
                  <Loadout
                    call={(...x) => client.call(...x)}
                    hosts={state.hosts}
                    only={modelsHost}
                    setup={(a, host) => go({ k: 'agents' }, host, a, host)}
                  />
                )}
              </>
            )}
            {hostPage
              && (gone ? (
                <div className="muted">{t('settings.gone')}</div>
              ) : page.k === 'host' ? (
                <>
                  <Tabs>
                    {hostTabs.map((x) => (
                      <Tab
                        key={x}
                        on={x === hostTab}
                        onClick={() => go({ k: 'host', tab: x })}
                      >
                        {t(`settings.hostTab.${x}`)}
                      </Tab>
                    ))}
                  </Tabs>
                  {hostTab === 'ssh' ? (
                    <ConnectionPage
                      key={`c/${host}`}
                      client={client}
                      host={host}
                    />
                  ) : (
                    <fieldset
                      className="host-page"
                      // the overview stays live offline: its danger zone and Prepare go over ssh, not hostd
                      disabled={hostTab === 'env' && !h!.connected}
                      key={host}
                    >
                      <HostWarning
                        client={client}
                        h={h!}
                      />
                      {hostTab === 'env' ? (
                        <EnvTab
                          client={client}
                          h={h!}
                          toEnv={() => go({ k: 'env' })}
                        />
                      ) : (
                        <OverviewTab
                          client={client}
                          h={h!}
                          install={(x, up) => guard(() => install(host, x, up))}
                          toAgents={() => go({ k: 'agents' })}
                          // the Archive page edits them, but not on a paired device or in a locked dock.json
                          toArchive={isRemote || locked ? undefined : () => go({ k: 'archive' })}
                          remove={() =>
                            client.removeHost(host).then(
                              () => (setHost(state.hosts[0]?.name ?? ''), setPage({ k: 'hosts' })),
                              (e) => notify(e),
                            )
                          }
                          disable={() =>
                            client.enableHost(host, false).then(
                              () => (setHost(state.hosts[0]?.name ?? ''), setPage({ k: 'hosts' })),
                              (e) => notify(e),
                            )
                          }
                        />
                      )}
                    </fieldset>
                  )}
                </>
              ) : page.k === 'agents' ? (
                <>
                  {/* not in a fieldset: its hosts table lists every host; an open host's sections disable themselves */}
                  <AgentsPage
                    key={host}
                    client={client}
                    h={h!}
                    agent={agent}
                    setAgent={pickAgent}
                    row={row.current ?? openHost ?? undefined}
                    toAccounts={toAccounts && (() => guard(toAccounts))}
                    login={(on, a, device, target) => guard(() => login(on, a, device, target))}
                    logout={(on, a, target) => guard(() => logout(on, a, target))}
                    install={(on, x, up) => guard(() => install(on, x, up))}
                    openFile={openFile}
                    fileItems={fileItems}
                    dock={layer}
                    dockBad={locked}
                    saveDock={saveDock}
                    guard={guard}
                  />
                </>
              ) : page.k === 'env' ? (
                <EnvAll
                  client={client}
                  copy={locked}
                  initSub={subTab === 'files' ? 'files' : undefined}
                />
              ) : HOST_ROWS.includes(page.k) ? (
                <>
                  {page.k === 'permissions' && <PermFlow />}
                  {page.k === 'screen' && <LabRow lab="browser" />}
                  {page.k === 'boxes' && <LabRow lab="boxes" />}
                  {/* the forge CLIs' sign-in on every host: tables above the app layer and the hosts' rows */}
                  {page.k === 'git' && (
                    <ForgeSignin
                      client={client}
                      login={(on, a, device, target) => guard(() => login(on, a, device, target))}
                      logout={(on, a, target) => guard(() => logout(on, a, target))}
                      install={install}
                    />
                  )}
                  {APP_ROWS.includes(page.k) && !isRemote && (
                    <fieldset
                      className="host-page"
                      disabled={locked}
                    >
                      <Sec
                        id="all"
                        title={t('settings.allHosts')}
                      >
                        {page.k === 'permissions' ? (
                          <PermissionsPage
                            key=""
                            client={client}
                            h={appH!}
                            app={(p) =>
                              saveDock(p).then(() =>
                                // the hosts' rows read their copies of it again
                                state.hosts.filter((o) => o.connected).forEach((o) => sums.saved(o.name)),
                              )
                            }
                            dock={layer}
                          />
                        ) : page.k === 'subchats' ? (
                          <SubchatsPage
                            key=""
                            client={client}
                            h={appH!}
                            app={(p) =>
                              saveDock(p).then(() =>
                                // the hosts' rows show what they inherit from it: they read their copies again
                                state.hosts
                                  .filter((o) => o.connected)
                                  .forEach((o) => void readSettings(client.call, o.name)),
                              )
                            }
                            dock={layer}
                          />
                        ) : (
                          <GitPage
                            key=""
                            client={client}
                            h={appH!}
                            app={saveDock}
                            dock={layer}
                          />
                        )}
                      </Sec>
                    </fieldset>
                  )}
                  {page.k === 'boxes' && lab('boxes') && (
                    <PoolHosts
                      call={client.call}
                      hosts={state.hosts}
                      open={openHost}
                      setOpen={(x) => guard(() => setOpenHost(x))}
                      render={(o) => (
                        <>
                          <HostWarning
                            client={client}
                            h={o}
                          />
                          <BoxesPage
                            client={client}
                            h={o}
                            install={(x) => guard(() => install(o.name, x))}
                          />
                        </>
                      )}
                    />
                  )}
                  {page.k !== 'boxes' && (
                    <HostRows
                      hosts={state.hosts}
                      open={openHost}
                      // an unsaved draft asks before another host row opens
                      setOpen={(x) => guard(() => setOpenHost(x))}
                      summary={page.k === 'permissions' ? sums.of : undefined}
                      render={(o) => (
                        <>
                          <HostWarning
                            client={client}
                            h={o}
                          />
                          {page.k === 'permissions' ? (
                            <PermissionsPage
                              key={o.name}
                              client={client}
                              h={o}
                              saved={() => sums.saved(o.name)}
                            />
                          ) : page.k === 'subchats' ? (
                            <SubchatsPage
                              key={o.name}
                              client={client}
                              h={o}
                            />
                          ) : page.k === 'screen' ? (
                            <ScreenPage
                              key={o.name}
                              client={client}
                              h={o}
                              install={(x) => guard(() => install(o.name, x))}
                            />
                          ) : (
                            <Fragment key={o.name}>
                              <GitPage
                                client={client}
                                h={o}
                              />
                              <ForgeTokens
                                client={client}
                                h={o}
                              />
                            </Fragment>
                          )}
                        </>
                      )}
                    />
                  )}
                </>
              ) : (
                <fieldset
                  className="host-page"
                  disabled={page.k !== 'repo' && ((page.k !== 'factory' && !h!.connected) || (!!appLayer && locked))} // a project's page disables its own; Factory reads appH
                  key={host}
                >
                  {page.k !== 'factory' && page.k !== 'repo' && (
                    <HostWarning
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'factory' && (
                    <FactoryPage
                      client={client}
                      h={appH!}
                      app={appLayer}
                      dock={layer}
                      toHosts={() => go({ k: 'hosts' })}
                    />
                  )}
                  {page.k === 'repo' && proj && (
                    <ProjectPage
                      key={`${host}/${proj.id}`}
                      sub={sub}
                      client={client}
                      host={host}
                      copy={copies.find((o) => o.value === copyKey)?.label}
                      p={proj}
                      workspaces={h!.workspaces.filter((w) => w.projectId === proj.id).length}
                      removed={() => setPage({ k: 'projects' })}
                      toEnv={() => hostEnv(host)}
                      dock={isRemote ? undefined : saveDock}
                      layer={layer}
                      locked={locked}
                    />
                  )}
                </fieldset>
              ))}
          </div>
          <div
            className="settings-foot"
            ref={setFoot}
          />
          {dockFile.dialog}
        </Ctx.Provider>
      </main>
    </div>
  )
}
