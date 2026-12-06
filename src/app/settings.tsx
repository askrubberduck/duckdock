/** @jsxImportSource react */
// Settings screen (⌘,): full screen. On the left search and pages in groups: app (this browser, every host), agents,
// work, projects (one row per repo across hosts, sidebar.ts's groups; a page in tabs, SUBS, a copy picked in its head),
// hosts (one page each, in tabs: overview, ssh, behaviour; then the hub), host groups and access. Per-host pages
// (PER_HOST) show a row per host (HOST_ROWS, an All hosts form above on APP_ROWS) or a host picker in the head, whose
// All hosts edits the app layer (APP_LAYER); a pick never switches the app's current host. Atomic values (segments,
// radios, one-line fields on blur/Enter) save at once with a small saved/failed mark; composite edits (env tables,
// scripts, local overrides) collect in a draft with a dirty footer (⌘S / Discard). Saves send a JSON merge patch from
// the loaded copy to the edited one; hostd validates and its error shows inline. App prefs live in this browser only,
// except the loadout (models.tsx); groups and pins are serve's state.db's (shared.ts).
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { kitSource } from '../client/kit-look.ts'
import { AGENT_NAME, fmtTime, hostLook } from '../client/look.ts'
import type { LoginKind } from '../client/native.ts'
import { readSettings } from '../client/scope.ts'
import { currentHost, groups, originOf, type Group } from '../client/sidebar.ts'
import { dockWaits, key, notify, state, notifyError } from '../client/store.ts'
import { tasksUnder } from '../client/tasks.ts'
import { t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import { AGENTS, type AgentKind, type Project, type ToolStatus } from '../protocol.ts'
import { AgentsPage, type AgentTab } from './agents.tsx'
import type { WsClient } from './app-types.ts'
import { DevicesPage } from './devices.tsx'
import { keyChar } from './keys.ts'
import { sysOpen } from './menus/overlays.tsx'
import { lab, Loadout, offHosts } from './models.tsx'
import { prefs } from './prefs.ts'
import { GeneralPage, LabRow, NotificationsPage, AppearancePage } from './settings-app.tsx'
import { ArchivePage } from './settings-archive.tsx'
import { ArtifactsPage, ProjectOverrides } from './settings-artifacts.tsx'
import { DockBanner, useDock } from './settings-dock.tsx'
import { GroupsPage } from './settings-groups.tsx'
import { FactoryPage } from './settings-host-factory.tsx'
import { McpPage } from './settings-host-mcp.tsx'
import { ConnectionPage, EnvTab, GitPage, HostWarning, hostTabOf, OverviewTab, type HostTab } from './settings-host.tsx'
import { HubPage } from './settings-hub.tsx'
import { GhSignin, Trackers, type TicketsApi } from './settings-integrations.tsx'
import { Ctx, HostRows, Sec } from './settings-kit.tsx'
import { KitsPage } from './settings-kits.tsx'
import { PermFlow, PermissionsPage, usePermSummaries } from './settings-permissions.tsx'
import { ProjectPage, SUBS, subOf, type Sub } from './settings-project.tsx'
import { SubchatsPage } from './settings-subchats.tsx'
import { TasksSec } from './settings-tasks.tsx'
import { EnvAll } from './settings-vault.tsx'
import { isRemote } from './tauri.ts'
import { Icon, type IconName } from './ui/icons.tsx'
import { StatusDot } from './ui/list.tsx'
import { Seg, type MenuItems } from './ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Tab, Tabs } from './ui/ui.tsx'

// The nav's groups, in its order (the human, 2026-12-06); the repositories go after WORK, the host list before HOSTS.
const PERSONAL = ['general', 'appearance', 'notifications'] as const
const AGENTS_PAGES = ['agents', 'models', 'subchats', 'permissions', 'mcp'] as const
const WORK = ['git', 'trackers', 'factory', 'board', 'artifacts'] as const
const HOSTS = ['hub'] as const // below the host list and Add host
const HOST_GROUPS = ['groups', 'env', 'kits', 'archive'] as const
const ACCESS = ['devices'] as const
const PAGES = [...PERSONAL, ...AGENTS_PAGES, ...WORK, ...HOSTS, ...HOST_GROUPS, ...ACCESS]
// Pages in testing: a tag on their nav item (the human's, 2026-11-22); MCP Relay and Factory experimental, the rest beta.
const BETA: readonly string[] = ['board', 'artifacts', 'kits', 'archive', 'devices']
const EXPERIMENTAL: readonly string[] = ['mcp', 'factory']
type PageK = (typeof PAGES)[number]
// Pages of one host's data till their app layer lands: a host picker in the head.
const PER_HOST: readonly PageK[] = ['agents', 'env', 'permissions', 'subchats', 'mcp', 'factory', 'git']
// Factory: the app layer too, its picker's All hosts (the default) edits it, a host its own layer.
const APP_LAYER: readonly Page['k'][] = ['factory']
// Per-host pages in layout A: no host picker, every host a row (HostRows); APP_ROWS' app-layer form above them.
const HOST_ROWS: readonly Page['k'][] = ['env', 'permissions', 'subchats', 'mcp', 'git']
const APP_ROWS: readonly Page['k'][] = ['permissions', 'subchats', 'mcp', 'git']
// Factory only with the "factory" lab, MCP Relay with the "mcp" one. A paired phone has
// every page but the Mac's own (archive, devices) and the hub's (serve --remote's REMOTE_DENIED); no form of
// the app layer (dock.json is the Mac's file).
const REMOTE_OFF: readonly PageK[] = ['hub', 'archive', 'devices']
// A page of a host's (per host, or its models): none while every host is off.
const shown = (ks: readonly PageK[]) =>
  ks.filter(
    (k) =>
      !(isRemote && REMOTE_OFF.includes(k))
      && (k !== 'factory' || lab('factory'))
      && (k !== 'mcp' || lab('mcp'))
      && (!!state.hosts.length || (k !== 'models' && !PER_HOST.includes(k))),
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
  appearance: 'sparkles',
  notifications: 'bell',
  models: 'listChecks',
  trackers: 'puzzle',
  hub: 'layers',
  board: 'board',
  artifacts: 'file',
  groups: 'layers',
  kits: 'layers',
  archive: 'folder',
  devices: 'phone',
  agents: 'terminal',
  env: 'key',
  permissions: 'shieldCheck',
  subchats: 'gitBranch',
  mcp: 'plug',
  git: 'file',
  factory: 'layers',
} as const
const pageTitle = (k: PageK) => t(`settings.page.${k}`)
// Search terms per page beyond its title: its field labels, in the current language.
const TERMS: Record<PageK, () => string[]> = {
  general: () => [
    t('settings.about'),
    t('settings.openFile'),
    'about version build github prefs.json',
    t('settings.app.language'),
    'English Русский language язык',
    t('settings.app.showCost'),
    'cost price usd $',
    t('settings.app.tips'),
    'tip hint совет',
    t('settings.app.openLinks'),
    'open links browser url',
    t('settings.app.openGitLinks'),
    'git pr ticket github link',
    t('settings.app.hostBrowser'),
    'chrome chromium edge brave',
    t('settings.app.browserProfile'),
    'profile cookies профиль',
    t('settings.app.openWith'),
    t('settings.app.customCommand'),
    'vs code zed',
    t('settings.app.lineNumbers'),
    'line numbers gutter',
  ],
  notifications: () => [
    t('settings.app.notifyApproval'),
    t('settings.app.notifyTurn'),
    t('settings.app.notifyError'),
    t('settings.app.notifyScript'),
    'notify',
  ],
  appearance: () => [
    t('settings.app.theme'),
    t('settings.app.themeLight'),
    t('settings.app.themeDark'),
    'theme dark light',
    t('settings.app.chatWidth'),
    'width narrow medium full',
    t('settings.app.zoom'),
    'zoom scale',
    t('settings.app.terminal'),
    t('settings.app.fontSize'),
    t('settings.app.fontFamily'),
    t('settings.app.scrollback'),
    'font',
  ],
  models: () => [t('loadout.title'), 'model loadout slot effort fast', t('models.effort'), t('models.fast')],
  trackers: () => [
    'linear jira atlassian ticket issue token api key',
    'agents mcp relay sync repo repository project team filter',
    t('trackers.test'),
    t('trackers.agents'),
    t('trackers.repos'),
  ],
  board: () => ['board posts tags wake', t('labs.board.note'), lab('board') ? t('settings.overrides') : ''],
  artifacts: () => [
    'artifacts claude doc copy folder comments wake',
    t('labs.artifacts.note'),
    ...(lab('artifacts') && !isRemote
      ? [t('settings.project.artifactCopy'), t('settings.project.artifactDir'), t('settings.project.commentWake')]
      : []),
    lab('artifacts') ? t('settings.overrides') : '',
  ],
  hub: () => ['hub central ssh members key relay mcp trackers', t('hub.host'), t('hub.members')],
  groups: () => ['group groups hosts kits variables env', t('groups.new')],
  kits: () => ['kit kits ddkit skills agents commands instructions library', t('kits.import'), t('kits.dir')],
  archive: () => [
    'archive backup copy history state.db transcripts icloud dropbox restore',
    t('archive.on'),
    t('archive.dir'),
    t('archive.extra'),
    t('archive.keepAll'),
    t('archive.clean'),
    t('archive.history'),
    t('archive.checkpoints'),
    'checkpoints retention history cleanup',
  ],
  mcp: () => ['mcp server tools stdio command repos origin secret', t('mcp.repos'), t('mcp.fromHub')],
  devices: () => [
    'phone iphone ipad tailscale tailnet remote pair qr code token revoke launchagent',
    t('devices.access'),
    t('devices.add'),
    t('devices.paired'),
    t('devices.revoke'),
    t('devices.term'),
  ],
  agents: () => [
    AGENTS.join(' '),
    t('settings.plan'),
    'plan mode',
    t('settings.newChats'),
    t('settings.steer'),
    'steer queue',
    t('settings.style'),
    'writing style',
    t('settings.stream'),
    t('settings.groupSteps'),
    t('agents.signin'),
    t('agents.cli'),
    t('agents.api'),
    'api key login usage limit plan balance credits',
    t('usage.title'),
    t('agents.executable'),
    t('agents.advTitle'),
    'proxy base url home CLAUDE_CONFIG_DIR CODEX_HOME',
    t('settings.agents.defaultPermission'),
    t('usageLimit.title'),
    t('perm.codexServer'),
    'settings.json config.toml',
  ],
  env: () => [
    'environment variables PATH secret token key password ssh netrc',
    t('env.kindSecret'),
    t('settings.allHosts'),
    t('env.allChats'),
    ...(lab('vault') ? ['vault file files', t('vault.files')] : []),
  ],
  permissions: () => [
    t('perm.rules'),
    t('perm.probe'),
    t('perm.reviewer'),
    'permissions rules allow deny ask auto approval reviewer guardian права правила ревьюер',
  ],
  subchats: () => [
    t('spawn.title'),
    t('spawn.agents'),
    t('spawn.max'),
    ...(lab('tasks') || lab('factory') ? [t('task.title')] : []),
    'subchats spawn subagents agents start tasks подчаты',
  ],
  git: () => [
    t('settings.project.branchPrefix'),
    'branch prefix',
    t('settings.project.autoArchive'),
    t('settings.project.deleteBranch'),
    t('settings.project.pushUpstream'),
    'archive delete upstream push',
    t('settings.git.signingHint'),
    'signing sign gpg ssh key commit.gpgsign',
  ],
  factory: () => [
    'factory line wip limits budget class reviewers pool roles queue intake check protected merge signoff admin',
    t('factorySettings.group.line'),
    t('factorySettings.group.classes'),
    t('factorySettings.group.queue'),
    t('factorySettings.group.merge'),
    t('factorySettings.key.protected'),
    t('factorySettings.key.intake.status'),
    t('factorySettings.group.code'),
    t('factorySettings.group.review'),
    t('factorySettings.group.roles'),
  ],
}
// A host's tabs' search terms beyond their titles.
const HOST_TERMS: Record<HostTab, () => string[]> = {
  overview: () => [
    t('settings.sys.title'),
    'system cpu memory load uptime ip os',
    'hostd',
    t('menu.restartHostd'),
    t('prep.title'),
    t('menu.hostBrowser'),
    'browser tunnel socks',
    t('settings.adv.tools'),
    'git gh tmux version tools',
    t('settings.hosts.missing'),
    t('settings.hosts.disable'),
    t('settings.hosts.remove'),
  ],
  ssh: () => [
    'ssh ssh_config hostname host user port identity key agent ssh-agent jump proxyjump bastion check expert remote binary',
    t('host.sec.address'),
    t('host.sec.auth'),
    t('host.sec.route'),
    t('host.f.key'),
    t('host.f.jump'),
    t('host.check.title'),
    t('host.ex.bin'),
  ],
  env: () => [
    'environment variables PATH secret token key password',
    t('env.kindSecret'),
    t('env.own'),
    t('settings.adv.shell'),
    'shell',
  ],
}
// A project's tabs' search terms beyond their titles.
const SUB_TERMS: Record<Sub, () => string[]> = {
  overview: () => [
    t('settings.sec.trust'),
    t('settings.project.file'),
    t('settings.project.workspaces'),
    t('side.removeProject'),
    'trust path settings.toml remove',
  ],
  git: () => [
    t('settings.project.remote'),
    t('settings.project.branchPrefix'),
    t('settings.project.baseBranch'),
    t('settings.project.autoArchive'),
    t('settings.project.deleteBranch'),
    t('settings.project.pushUpstream'),
    t('settings.project.files'),
    'remote branch prefix base origin archive merge delete upstream push files copy gitignored',
  ],
  scripts: () => [
    t('settings.project.setup'),
    t('settings.project.teardown'),
    t('settings.project.runMode'),
    t('settings.project.runScripts'),
    t('settings.sec.variables'),
    'settings.toml conductor setup teardown run variables env secret',
  ],
  chats: () => [
    t('settings.project.prompt'),
    t('settings.project.plan'),
    t('settings.project.style'),
    t('settings.project.layout'),
    t('settings.project.subchats'),
    t('settings.feed'),
    ...(lab('artifacts')
      ? [
          t('labs.artifacts'),
          t('settings.project.artifactCopy'),
          t('settings.project.artifactDir'),
          t('settings.project.commentWake'),
        ]
      : []),
    t('settings.sec.views'),
    t('spawn.title'),
    t('settings.project.effective'),
    'prompt instructions views plan style layout feed',
  ],
  factory: () => [
    'line wip limits classes roles intake check protected merge signoff admin',
    t('factorySettings.group.merge'),
    t('factorySettings.key.protected'),
    t('factorySettings.key.intake.status'),
  ],
}
type Page = { k: PageK } | { k: 'repo'; key: string; id: Project['id']; sub: Sub } | { k: 'host'; tab: HostTab }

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
  reconnect,
  openFile,
  fileItems,
}: {
  client: WsClient
  tickets: TicketsApi
  init: { tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string; row?: true } // row: that host's row on Agents opens; project: "host/projectId"; sec: a section to scroll to
  close: () => void
  login: (host: string, kind: LoginKind, device?: boolean, target?: string) => void // target: an agent's provider
  logout: (host: string, kind: LoginKind, target?: string) => void
  install: (host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) => void
  kitTerm?: (host: string, kit: string, tool: string, argv: string[]) => void // a kit tool's install that wants a password
  kitAgent?: Parameters<typeof KitsPage>[0]['agent']
  toAccounts?: () => void // the Usage page's accounts and limits
  addHost: () => void
  reconnect: (host: string) => void
  openFile: (host: string, path: string) => void // an agent's settings file or the app's (About), in the user's editor
  fileItems: (host: string, path: string) => MenuItems
}) {
  const pk = init.project
  const [host, setHost] = useState(() => {
    const want = pk ? pk.slice(0, pk.indexOf('/')) : init.host
    return state.hosts.some((h) => h.name === want) ? want! : (state.hosts[0]?.name ?? '') // '': none (all off)
  })
  const [page, setPage] = useState<Page>(() => {
    if (isRemote && REMOTE_OFF.includes(init.tab as PageK)) return { k: 'general' }
    if (init.tab === 'host') return { k: 'host', tab: hostTabOf(init.sec) }
    if (init.tab !== 'project') return { k: init.tab }
    const g = repoRows().find((x) => x.on.some((o) => key(o.h.name, o.p.id) === pk))
    return g
      ? { k: 'repo', key: g.key, id: g.on.find((o) => key(o.h.name, o.p.id) === pk)!.p.id, sub: subOf(init.sec) }
      : { k: 'general' }
  })
  // The project the host's Factory page opens on: a deep link's.
  const facPick = init.tab === 'factory' && pk ? pk.slice(pk.indexOf('/') + 1) : undefined
  const [dock, setDock] = useState(!facPick) // APP_LAYER pages: All hosts picked; a project's factory opens on its host
  // HOST_ROWS pages and Agents: the host whose row is open. A page opens with none; only a link to a host's row opens one.
  const [openHost, setOpenHost] = useState<string | null>(null)
  const sums = usePermSummaries(client, state.hosts, page.k === 'permissions')
  const [agent, setAgent] = useState<AgentTab>(init.agent ?? 'claude') // the open tab on Agents
  const dockFile = useDock(client),
    file = dockFile.file
  const [q, setQ] = useState('')
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const [rmOff, setRmOff] = useState<string | null>(null) // an off host's Remove, asked
  const [foot, setFoot] = useState<HTMLDivElement | null>(null)
  const save = useRef<(() => void) | null>(null) // the open draft's (Dirty)
  const sec = useRef(init.sec)
  const row = useRef(init.row && init.host) // the first page's alone
  useEffect(() => void (row.current = undefined), [])
  const search = useRef<HTMLInputElement>(null)
  const guard = (go: () => void) => (dirty ? setLeaving(() => go) : go())
  const pickAgent = (a: AgentTab) => a !== agent && guard(() => setAgent(a)) // the draft is the open agent's
  const go = (to: Page, toHost = host, a?: AgentKind, row?: string) => {
    if (JSON.stringify(to) === JSON.stringify(page) && toHost === host)
      return HOST_ROWS.includes(to.k) && row && openHost !== row ? guard(() => setOpenHost(row)) : a && pickAgent(a)
    // another tab of the same copy: its draft is one for all of them, kept
    if (to.k === 'repo' && page.k === 'repo' && to.key === page.key && to.id === page.id && toHost === host)
      return (setLeaving(null), setPage(to))
    guard(() => {
      setPage(to)
      setHost(toHost)
      setOpenHost(row ?? null)
      if (a) setAgent(a)
      setLeaving(null)
    })
  }
  const hostMcp = (to: string) => go({ k: 'mcp' }, to, undefined, to) // that host's own MCP row (a hub's), open
  const hostEnv = (to: string) => go({ k: 'host', tab: 'env' }, to) // that host's own values
  const leave = () => {
    const f = leaving
    setLeaving(null)
    setDirty(false)
    f?.()
  }

  // The screen takes the keys: what was focused behind it (the composer) would get them (main.tsx makes it inert).
  useEffect(() => search.current?.focus(), [])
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
  const appLayer = perHost && dock && APP_LAYER.includes(page.k) && !isRemote ? saveDock : undefined
  // The forms of dock.json's layers (the app's, a repository's): its own; while it does not parse, the app layer's pages
  // locked showing none, a repository's layer locked on its page (the copy's own settings stay editable).
  const onFile =
    !!appLayer
    || page.k === 'repo'
    || page.k === 'archive'
    || page.k === 'agents'
    || ((page.k === 'artifacts' || page.k === 'board') && lab(page.k))
    || APP_ROWS.includes(page.k)
  const bad = !!file && 'error' in file
  const locked = bad || (!!file && 'copy' in file) // a moved panel's copy: shown, not edited
  const layer = file && 'dock' in file ? file.dock : bad ? {} : undefined
  const hostPage = page.k === 'repo' || page.k === 'host' || perHost
  const gone =
    hostPage
    && ((HOST_ROWS.includes(page.k) ? !state.hosts.length : !h)
      || (page.k === 'repo' && !proj)
      || (page.k === 'factory' && !lab('factory'))
      || (page.k === 'mcp' && !lab('mcp')))
  // HOST_ROWS' app-layer form reads a connected host's settings: the screen's, else any up
  const appH = h?.connected ? h : (state.hosts.find((x) => x.connected) ?? h)
  useEffect(() => void (gone && dirty && notify(t('settings.lost'), 'error')), [gone]) // its page unmounted with the draft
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
  // sec: the section a pick scrolls to.
  const all: {
    page: Page
    host: string
    agent?: AgentKind
    sec?: string
    path: string
    terms: string
    only?: boolean
  }[] = [
    // Environment: one shared page; each host's own values are its tab, listed through tabsOf
    ...shown(PAGES)
      .filter((k) => !PER_HOST.includes(k) || k === 'env')
      .map((k) => ({ page: { k } as Page, host, path: pageTitle(k), terms: TERMS[k]().join(' ') })),
    // Git's gh sign-in: one table for every host, so one entry, not one in each host's Git
    ...shown(['git']).map((k) => ({
      page: { k } as Page,
      host,
      sec: 'gh',
      path: `${pageTitle(k)} › GitHub`,
      terms: `github gh login ${t('agents.signin')}`,
      only: true,
    })),
    ...state.hosts.flatMap((x) => [
      ...AGENTS.map((a) => ({
        page: { k: 'agents' } as Page,
        host: x.name,
        agent: a,
        path: `${pageTitle('agents')} › ${AGENT_NAME[a]} · ${x.name}`,
        terms: TERMS.agents().join(' '),
      })),
      ...shown(PER_HOST)
        .filter((k) => k !== 'agents' && k !== 'env')
        .map((k) => ({
          page: { k } as Page,
          host: x.name,
          path: `${pageTitle(k)} · ${x.name}`,
          terms: TERMS[k]().join(' '),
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
  const found = ql ? all.filter((x) => (x.only ? x.terms : `${x.path} ${x.terms}`).toLowerCase().includes(ql)) : []
  // A found host's entry on a host-rows page opens that host's row.
  const pick = (x: (typeof all)[number]) => (
    x.sec && (sec.current = x.sec),
    go(x.page, x.host, x.agent, !x.sec && HOST_ROWS.includes(x.page.k) ? x.host : undefined),
    setQ('')
  )
  const navBtn = (
    key: string,
    on: boolean,
    to: Page,
    toHost: string,
    icon: IconName | null,
    label: ReactNode,
    cls = '',
  ) => (
    <button
      key={key}
      className={`ghost nav-item${cls}${on ? ' on' : ''}`}
      aria-current={on ? 'page' : undefined}
      onClick={() => go(to, toHost)}
    >
      {icon && (
        <Icon
          name={icon}
          size={14}
        />
      )}
      {label}
    </button>
  )
  const items = (ks: readonly PageK[]) =>
    shown(ks).map((k) =>
      navBtn(
        k,
        page.k === k,
        { k },
        host,
        ICON[k],
        BETA.includes(k) || EXPERIMENTAL.includes(k) ? (
          <>
            <span
              className="trunc"
              title={pageTitle(k)}
            >
              {pageTitle(k)}
            </span>
            <span className={`lab-tag${BETA.includes(k) ? ' beta' : ''}`}>
              {t(BETA.includes(k) ? 'settings.beta' : 'settings.experimental')}
            </span>
          </>
        ) : (
          pageTitle(k)
        ),
      ),
    )
  const group = (title: string, ks: readonly PageK[]) =>
    shown(ks).length > 0 && [
      <div
        key={title}
        className="nav-group"
      >
        {title}
      </div>,
      ...items(ks),
    ]
  // A per-host page's host, in its head: switching keeps the page.
  const picker = perHost && !HOST_ROWS.includes(page.k) && page.k !== 'agents' && (
    <select
      aria-label={t('common.host')}
      value={appLayer ? '' : host}
      onChange={(e) => (e.target.value ? (setDock(false), go(page, e.target.value)) : setDock(true))}
    >
      {APP_LAYER.includes(page.k) && !isRemote && <option value="">{t('settings.allHosts')}</option>}
      {state.hosts.map((x) => (
        <option
          key={x.name}
          value={x.name}
        >
          {x.connected ? x.name : `${x.name} · ${t('settings.nav.offline')}`}
        </option>
      ))}
    </select>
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
      className="settings settings-screen"
      role="dialog"
      aria-modal="true"
      aria-label={t('settings.title')}
    >
      <nav
        className="settings-nav"
        data-tauri-drag-region
      >
        <input
          ref={search}
          className="settings-search"
          type="search"
          placeholder={t('settings.search')}
          value={q}
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && found[0] && pick(found[0])}
        />
        {ql ? (
          <div className="found">
            {found.map((x) => (
              <button
                key={JSON.stringify([x.page, x.host, x.agent, x.sec])}
                className="ghost nav-item"
                onClick={() => pick(x)}
              >
                {x.path}
              </button>
            ))}
            {!found.length && <Empty>{t('settings.searchEmpty')}</Empty>}
          </div>
        ) : (
          <>
            {group(t('settings.group.personal'), PERSONAL)}
            {group(t('settings.group.agents'), AGENTS_PAGES)}
            {group(t('settings.group.work'), WORK)}
            {!!repos.length && <div className="nav-group">{t('settings.group.repos')}</div>}
            {repos.map((g) => {
              const on = [...new Set(originOf(g) ? g.on.map((o) => o.h.name) : [])],
                more = on.length > 2 ? on.slice(1) : []
              return navBtn(
                `r/${g.key}`,
                page.k === 'repo' && page.key === g.key,
                ...toRepo(g),
                'folder',
                <>
                  <span className="mono">{repoName(g)}</span>
                  <span className="grow" />
                  {(more.length ? on.slice(0, 1) : on).map((x) => (
                    <span
                      key={x}
                      className="badge"
                    >
                      {x}
                    </span>
                  ))}
                  {!!more.length && (
                    <span
                      className="badge"
                      title={more.join(', ')}
                    >
                      +{more.length}
                    </span>
                  )}
                </>,
              )
            })}
            <div className="nav-group">{t('settings.group.hosts')}</div>
            {state.hosts.map((x) => {
              const l = hostLook(x)
              return navBtn(
                `h/${x.name}`,
                page.k === 'host' && host === x.name,
                { k: 'host', tab: 'overview' },
                x.name,
                null,
                <>
                  <StatusDot
                    role={l.role}
                    hollow={!x.connected}
                    pulse={l.pulse}
                  />
                  <span className="mono">{x.name}</span>
                  {!!x.hub?.length && <span className="badge accent">{t('settings.page.hub')}</span>}
                  <span className="grow" />
                  <span className="dim">
                    {x.name === cur ? t('settings.nav.current') : l.role === 'ok' ? '' : x.connected ? l.word : l.down}
                  </span>
                </>,
                ' nav-host',
              )
            })}
            {/* the Mac's hosts: none turned on or removed from a phone */}
            {(isRemote ? [] : offHosts()).map((x) => (
              <div
                key={`off/${x}`}
                className="nav-host host-off"
              >
                <span className="dot hollow" />
                <span className="mono dim">{x}</span>
                <span className="grow" />
                <span className="dim">{t('settings.nav.off')}</span>
                <button
                  className="sm"
                  onClick={() => client.enableHost(x, true).catch(notifyError)}
                >
                  {t('settings.hosts.enable')}
                </button>
                {x !== 'local' && (
                  <button
                    className="sm danger"
                    onClick={() => setRmOff(x)}
                  >
                    {t('settings.hosts.remove')}
                  </button>
                )}
              </div>
            ))}
            {rmOff && (
              <ConfirmDialog
                text={t('confirm.removeHostOff', { name: rmOff })}
                act={() => client.removeHost(rmOff).catch(notifyError)}
                close={() => setRmOff(null)}
              />
            )}
            {!isRemote && (
              <button
                className="ghost nav-item"
                onClick={() => guard(addHost)}
              >
                <Icon
                  name="plus"
                  size={14}
                />
                {t('cmd.addHost')}
              </button>
            )}
            {items(HOSTS)}
            {group(t('settings.group.hostGroups'), HOST_GROUPS)}
            {group(t('settings.group.access'), ACCESS)}
          </>
        )}
      </nav>
      <main className="settings-main">
        <div
          className="settings-head"
          data-tauri-drag-region
        >
          <h2 className="trunc">{title}</h2>
          {picker}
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
          <div className="settings-body">
            {repo && page.k === 'repo' && (
              <div className="layer-bar">
                <span className="mono small">
                  <b>{originOf(repo) ?? proj?.path}</b>
                  {originOf(repo) ? proj && ` · ${proj.path}` : ` · ${t('settings.repo.noOrigin')}`}
                </span>
                <span className="grow" />
                {repo.on.length > 1 && <span className="dim small">{t('settings.repo.copy')}</span>}
                {repo.on.length > 3 ? (
                  <select
                    aria-label={t('settings.repo.copy')}
                    value={copyKey}
                    onChange={(e) => toCopy(e.target.value)}
                  >
                    {!proj && <option value="" />}
                    {copies.map((o) => (
                      <option
                        key={o.value}
                        value={o.value}
                      >
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : repo.on.length > 1 ? (
                  <Seg
                    name="copy"
                    label={t('settings.repo.copy')}
                    value={copyKey}
                    onChange={toCopy}
                    options={copies}
                  />
                ) : (
                  <span className="dim small mono">{copyName(repo, repo.on[0]!)}</span>
                )}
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
                    ? t(page.k === 'repo' ? 'settings.repo.quiet' : 'settings.quiet', {
                        host,
                        at: fmtTime(h.downSince),
                      })
                    : t(page.k === 'repo' ? 'settings.repo.offline' : 'settings.offline', { host })}
                  {h.error ? `\n${h.error}` : ''}
                </span>
                {(page.k === 'repo' || (page.k === 'host' && hostTab !== 'ssh')) && hostTabs.includes('ssh') && (
                  <button
                    className={page.k === 'repo' ? 'sm' : undefined}
                    onClick={() => go({ k: 'host', tab: 'ssh' })}
                  >
                    {t(page.k === 'repo' ? 'settings.repo.toSsh' : 'settings.toSsh')}
                  </button>
                )}
                <button
                  className={page.k === 'repo' ? 'sm' : undefined}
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
              />
            )}
            {page.k === 'notifications' && <NotificationsPage push={isRemote ? client.push : undefined} />}
            {page.k === 'appearance' && <AppearancePage />}
            {page.k === 'trackers' && <Trackers api={tickets} />}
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
                toMcp={lab('mcp') ? hostMcp : undefined}
              />
            )}
            {page.k === 'groups' && (
              <GroupsPage
                client={client}
                toEnv={() => go({ k: 'env' })}
              />
            )}
            {page.k === 'kits' && (
              <KitsPage
                client={client}
                term={isRemote ? undefined : kitTerm}
                agent={kitAgent}
                settings={{
                  toModels: () => go({ k: 'models' }),
                  toAgent: (a) => go({ k: 'agents' }, kitSource() ?? cur, a),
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
                />
              </fieldset>
            )}
            {page.k === 'devices' && shown(ACCESS).length > 0 && (
              <DevicesPage
                api={client.devices}
                open={(u) => sysOpen(client, u)}
                hosts={client
                  .hosts()
                  .filter((h) => h.name !== 'local' && h.connected)
                  .map((h) => h.name)}
              />
            )}
            {page.k === 'models' && state.hosts.length > 0 && (
              <Loadout
                call={(...x) => client.call(...x)}
                hosts={state.hosts}
                setup={(a, host) => go({ k: 'agents' }, host, a, host)}
              />
            )}
            {page.k === 'models' && h && layer && !isRemote && (lab('tasks') || lab('factory')) && (
              <TasksSec
                call={(...x) => client.call(...x)}
                host={host}
                own={layer.tasks}
                under={tasksUnder([])}
                write={saveDock}
                off={locked}
              />
            )}
            {hostPage
              && (gone ? (
                <div className="dim">{t('settings.gone')}</div>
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
                              () => (setHost(state.hosts[0]?.name ?? ''), setPage({ k: 'general' })),
                              (e) => notifyError(e),
                            )
                          }
                          disable={() =>
                            client.enableHost(host, false).then(
                              () => (setHost(state.hosts[0]?.name ?? ''), setPage({ k: 'general' })),
                              (e) => notifyError(e),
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
                  files={lab('vault')}
                  toHost={hostEnv}
                />
              ) : HOST_ROWS.includes(page.k) ? (
                <>
                  {page.k === 'permissions' && <PermFlow />}
                  {/* gh's sign-in on every host: one table above the app layer and the hosts' rows */}
                  {page.k === 'git' && (
                    <GhSignin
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
                        ) : page.k === 'git' ? (
                          <GitPage
                            key=""
                            client={client}
                            h={appH!}
                            app={saveDock}
                            dock={layer}
                          />
                        ) : (
                          <McpPage
                            key=""
                            client={client}
                            h={appH!}
                            app
                            toMcp={hostMcp}
                          />
                        )}
                      </Sec>
                    </fieldset>
                  )}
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
                        ) : page.k === 'git' ? (
                          <GitPage
                            key={o.name}
                            client={client}
                            h={o}
                          />
                        ) : (
                          <McpPage
                            key={o.name}
                            client={client}
                            h={o}
                            toMcp={hostMcp}
                          />
                        )}
                      </>
                    )}
                  />
                </>
              ) : (
                <fieldset
                  className="host-page"
                  disabled={page.k !== 'repo' && (!h!.connected || (!!appLayer && locked))} // a project's page disables its own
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
                      key={appLayer ? '' : host}
                      client={client}
                      h={h!}
                      init={facPick}
                      app={appLayer}
                      dock={layer}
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
                      removed={() => setPage({ k: 'general' })}
                      toEnv={() => hostEnv(host)}
                      toChats={() => go({ ...page, sub: 'chats' })}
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
