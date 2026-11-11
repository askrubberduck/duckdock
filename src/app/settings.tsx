/** @jsxImportSource react */
// Settings screen (⌘,): full screen. On the left search and pages in groups: personal (this browser, every host),
// hosts (each configured host, expanding to its agents, environment, git, advanced and projects; picking one never
// switches the app's current host). Atomic values (segments, radios, one-line fields on blur/Enter) save at once with a
// small saved/failed mark; composite edits (env tables, scripts, local overrides) collect in a draft
// with a dirty footer (⌘S / Discard). Saves send a JSON merge patch from the loaded copy to the edited
// one; hostd validates and its error shows inline. App prefs live in this browser only, except the loadout (models.tsx);
// groups and pins are serve's state.db's (shared.ts).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import type { Installable } from '../client/install.ts'
import { fmtTime } from '../client/look.ts'
import type { LoginKind } from '../client/native.ts'
import { getVersion, notify, state, subscribe, notifyError } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type ToolStatus } from '../protocol.ts'
import { AgentsPage } from './agents.tsx'
import { DevicesPage } from './devices.tsx'
import { keyChar } from './keys.ts'
import { lab, Loadout } from './models.tsx'
import { prefs, navProjects } from './prefs.ts'
import { GeneralPage, NotificationsPage, AppearancePage, EditorPage } from './settings-app.tsx'
import { FactoryPage } from './settings-host-factory.tsx'
import { McpPage } from './settings-host-mcp.tsx'
import { ConnectionPage, EnvPage, GitPage, AdvancedPage, HostWarning } from './settings-host.tsx'
import { HubPage } from './settings-hub.tsx'
import { Ctx, type WsClient } from './settings-kit.tsx'
import { ProjectPage } from './settings-project.tsx'
import { type TicketsApi, TrackersPage } from './settings-trackers.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import type { MenuItems } from './ui/menu.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

const APP_PAGES = ['general', 'appearance', 'notifications', 'models', 'editor', 'trackers', 'hub', 'devices'] as const
const HOST_PAGES = ['connection', 'agents', 'env', 'mcp', 'git', 'factory', 'advanced'] as const
type PageK = (typeof APP_PAGES)[number] | (typeof HOST_PAGES)[number]
// Devices only with the "remote" lab on. A paired phone keeps the pages of its own: serve --remote refuses what the rest
// write (the loadout, trackers, devices, every host's settings: secrets, trust, ssh).
const REMOTE_PAGES: readonly PageK[] = ['general', 'appearance', 'notifications']
const appPages = () => APP_PAGES.filter((k) => (isRemote ? REMOTE_PAGES.includes(k) : k !== 'devices' || lab('remote')))
// A host's pages: no Connection for local (no ssh), Factory only with the "factory" lab on.
const hostPages = (host: string) =>
  HOST_PAGES.filter((k) => (k !== 'connection' || host !== 'local') && (k !== 'factory' || lab('factory')))
// The deep-link vocabulary main.tsx uses: a page, or a project's.
export type SettingsTab = PageK | 'project'
const ICON = {
  general: 'settings',
  appearance: 'sparkles',
  notifications: 'bell',
  models: 'listChecks',
  editor: 'pencil',
  trackers: 'plug',
  hub: 'layers',
  devices: 'phone',
  connection: 'plug',
  agents: 'terminal',
  env: 'key',
  mcp: 'plug',
  git: 'file',
  factory: 'layers',
  advanced: 'wrench',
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
    t('settings.app.openLinks'),
    'link browser url',
    t('settings.app.hostBrowser'),
    'chrome chromium edge brave',
    t('settings.app.browserProfile'),
    'profile cookies профиль',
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
    t('settings.app.terminal'),
    t('settings.app.fontSize'),
    t('settings.app.fontFamily'),
    t('settings.app.scrollback'),
    'font',
  ],
  models: () => [t('loadout.title'), 'model loadout slot effort fast', t('models.effort'), t('models.fast')],
  editor: () => [t('settings.app.openWith'), t('settings.app.customCommand'), 'vs code zed'],
  trackers: () => [
    'linear jira atlassian ticket issue token api key agents mcp relay sync repo repository project team filter',
    t('trackers.test'),
    t('trackers.agents'),
    t('trackers.repos'),
  ],
  hub: () => ['hub central ssh members key relay mcp trackers', t('hub.host'), t('hub.members')],
  mcp: () => ['mcp server tools stdio command repos origin secret', t('mcp.repos'), t('mcp.fromHub')],
  devices: () => [
    'phone iphone ipad tailscale tailnet remote pair qr code token revoke launchagent',
    t('devices.access'),
    t('devices.add'),
    t('devices.paired'),
    t('devices.revoke'),
  ],
  connection: () => [
    'ssh ssh_config hostname host user port identity key agent ssh-agent jump proxyjump bastion check expert remote binary',
    t('host.sec.address'),
    t('host.sec.auth'),
    t('host.sec.route'),
    t('host.f.key'),
    t('host.f.jump'),
    t('host.check.title'),
    t('host.ex.bin'),
  ],
  agents: () => [
    AGENTS.join(' '),
    'github gh git',
    t('settings.plan'),
    'plan mode',
    t('agents.signin'),
    t('agents.cli'),
    t('agents.api'),
    'api key login usage limit plan balance credits',
    t('usage.title'),
    t('agents.executable'),
    t('agents.advTitle'),
    'proxy base url home CLAUDE_CONFIG_DIR CODEX_HOME',
    t('settings.agents.defaultPermission'),
    'settings.json config.toml',
  ],
  env: () => [
    'environment variables PATH secret token key password',
    t('settings.tab.secrets'),
    t('settings.secrets.value'),
  ],
  git: () => [
    t('settings.project.branchPrefix'),
    'branch prefix',
    t('settings.git.signingHint'),
    'signing sign gpg ssh key commit.gpgsign',
  ],
  factory: () => [
    'factory line wip limits budget class reviewers pool roles queue',
    t('factorySettings.group.line'),
    t('factorySettings.group.classes'),
    t('factorySettings.group.queue'),
    t('factorySettings.group.pool'),
    t('factorySettings.group.roles'),
  ],
  advanced: () => [
    'hostd',
    t('menu.restartHostd'),
    t('settings.adv.shell'),
    'shell git tmux version tools',
    t('settings.hosts.missing'),
    t('settings.hosts.remove'),
  ],
}
type Page = { k: PageK } | { k: 'project'; id: string }

export function Settings({
  client,
  tickets,
  init,
  close,
  login,
  install,
  addHost,
  reconnect,
  openFile,
  fileItems,
}: {
  client: WsClient
  tickets: TicketsApi
  init: { tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string } // project: "host/projectId"; sec: a section to scroll to
  close: () => void
  login: (host: string, kind: LoginKind, device?: boolean) => void
  install: (host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) => void
  addHost: () => void
  reconnect: (host: string) => void
  openFile: (host: string, path: string) => void // an agent's settings file or the app's (About), in the user's editor
  fileItems: (host: string, path: string) => MenuItems
}) {
  useSyncExternalStore(subscribe, getVersion)
  const pk = init.project
  const [host, setHost] = useState(() => {
    const want = pk ? pk.slice(0, pk.indexOf('/')) : init.host
    return state.hosts.some((h) => h.name === want) ? want! : (state.hosts[0]?.name ?? 'local')
  })
  // Expanded hosts in the nav: the opener's and the app's current one.
  const [open, setOpen] = useState(() => new Set([host, prefs().host ?? 'local']))
  const toggle = (x: string) => setOpen((o) => (o.has(x) ? (o.delete(x), new Set(o)) : new Set(o.add(x))))
  const [page, setPage] = useState<Page>(() =>
    isRemote && !REMOTE_PAGES.includes(init.tab as PageK)
      ? { k: 'general' }
      : init.tab === 'project' && pk
        ? { k: 'project', id: pk.slice(pk.indexOf('/') + 1) }
        : { k: init.tab === 'project' ? 'general' : init.tab },
  )
  // The project the host's Factory page opens on: a deep link's, or the project page's that opened it.
  const [facPick, setFacPick] = useState(() =>
    init.tab === 'factory' && pk ? pk.slice(pk.indexOf('/') + 1) : undefined,
  )
  const [agent, setAgent] = useState<AgentKind | 'gh' | 'typesafe' | null>(init.agent ?? 'claude') // the open row on Agents
  const [q, setQ] = useState('')
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const [foot, setFoot] = useState<HTMLDivElement | null>(null)
  const save = useRef<(() => void) | null>(null) // the open draft's (Dirty)
  const sec = useRef(init.sec)
  const search = useRef<HTMLInputElement>(null)
  const guard = (go: () => void) => (dirty ? setLeaving(() => go) : go())
  const pickAgent = (a: AgentKind | 'gh' | 'typesafe' | null) => a !== agent && guard(() => setAgent(a)) // the draft is the open agent's
  const go = (to: Page, toHost = host, a?: AgentKind) => {
    if (JSON.stringify(to) === JSON.stringify(page) && toHost === host) return a && pickAgent(a)
    guard(() => {
      setPage(to)
      setHost(toHost)
      setOpen((o) => new Set(o.add(toHost)))
      if (a) setAgent(a)
      setLeaving(null)
    })
  }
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
  const proj = page.k === 'project' ? h?.projects.find((p) => p.id === page.id) : undefined
  const cur = state.hosts.some((x) => x.name === prefs().host) ? prefs().host : 'local' // the app's, as main.tsx's
  const hostPage = page.k === 'project' || (HOST_PAGES as readonly string[]).includes(page.k)
  const gone =
    hostPage
    && (!h || (page.k === 'project' && !proj) || (page.k !== 'project' && !hostPages(host).some((k) => k === page.k)))
  useEffect(() => void (gone && dirty && notify(t('settings.lost'), 'error')), [gone]) // its page unmounted with the draft
  // Every page of every host, for search; a pick switches the host.
  const all: { page: Page; host: string; agent?: AgentKind; path: string; terms: string }[] = [
    ...appPages().map((k) => ({ page: { k } as Page, host, path: pageTitle(k), terms: TERMS[k]().join(' ') })),
    ...(isRemote ? [] : state.hosts).flatMap((x) => [
      ...AGENTS.map((a) => ({
        page: { k: 'agents' } as Page,
        host: x.name,
        agent: a,
        path: `${x.name} › ${pageTitle('agents')} › ${a}`,
        terms: TERMS.agents().join(' '),
      })),
      ...hostPages(x.name)
        .filter((k) => k !== 'agents')
        .map((k) => ({
          page: { k } as Page,
          host: x.name,
          path: `${x.name} › ${pageTitle(k)}`,
          terms: TERMS[k]().join(' '),
        })),
      ...navProjects(x).map((p) => ({
        page: { k: 'project', id: p.id } as Page,
        host: x.name,
        path: `${x.name} › ${p.name}`,
        terms: [
          t('settings.sec.trust'),
          t('settings.project.file'),
          t('settings.sec.scripts'),
          t('settings.sec.variables'),
          ...(lab('factory') ? [t('settings.sec.factory'), 'factory line wip limits'] : []),
          t('settings.page.advanced'),
          'settings.toml conductor setup teardown env',
        ].join(' '),
      })),
    ]),
  ]
  const ql = q.trim().toLowerCase()
  const found = ql ? all.filter((x) => `${x.path} ${x.terms}`.toLowerCase().includes(ql)) : []
  const pick = (x: (typeof all)[number]) => (go(x.page, x.host, x.agent), setQ(''))
  const navBtn = (key: string, on: boolean, to: Page, toHost: string, icon: IconName, label: string, cls = '') => (
    <button
      key={key}
      className={`ghost nav-item${cls}${on ? ' on' : ''}`}
      aria-current={on ? 'page' : undefined}
      onClick={() => go(to, toHost)}
    >
      <Icon
        name={icon}
        size={14}
      />
      {label}
    </button>
  )
  const item = (k: PageK) => navBtn(k, page.k === k, { k }, host, ICON[k], pageTitle(k))
  const on = t('settings.on', { host })
  const title =
    page.k === 'project' ? (
      proj && (
        <>
          <span className="mono">{proj.name}</span>{' '}
          <span className="scope">
            · {proj.path} · {on}
          </span>
        </>
      )
    ) : (
      <>
        {pageTitle(page.k)}
        {hostPage && (
          <>
            {' '}
            <span className="scope">· {on}</span>
          </>
        )}
      </>
    )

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
                key={`${x.host}${x.path}`}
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
            <div className="nav-group">{t('settings.group.personal')}</div>
            {appPages().map(item)}
            {!isRemote && <div className="nav-group">{t('settings.group.hosts')}</div>}
            {(isRemote ? [] : state.hosts).map((x) => [
              <button
                key={x.name}
                className="ghost nav-item nav-host"
                aria-expanded={open.has(x.name)}
                onClick={() => toggle(x.name)}
              >
                <span className={`dot ${x.connected ? 'ok' : 'hollow'}`} />
                <span className="mono">{x.name}</span>
                {!!x.hub?.length && <span className="badge accent">{t('settings.page.hub')}</span>}
                <Chev />
                <span className="grow" />
                <span className="dim">
                  {x.name === cur ? t('settings.nav.current') : x.connected ? '' : t('settings.nav.offline')}
                </span>
              </button>,
              ...(open.has(x.name)
                ? [
                    ...hostPages(x.name).map((k) =>
                      navBtn(
                        `${x.name}/${k}`,
                        page.k === k && host === x.name,
                        { k },
                        x.name,
                        ICON[k],
                        pageTitle(k),
                        ' sub',
                      ),
                    ),
                    ...navProjects(x).map((p) =>
                      navBtn(
                        `${x.name}/p/${p.id}`,
                        page.k === 'project' && page.id === p.id && host === x.name,
                        { k: 'project', id: p.id },
                        x.name,
                        'folder',
                        p.name,
                        ' sub mono',
                      ),
                    ),
                  ]
                : []),
            ])}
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
          </>
        )}
      </nav>
      <main className="settings-main">
        <div
          className="settings-head"
          data-tauri-drag-region
        >
          <h2>{title}</h2>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={() => guard(close)}
          />
        </div>
        <Ctx.Provider
          value={{ foot, setDirty, save, leaving: !!leaving, stay: () => setLeaving(null), leave, sec, guard }}
        >
          <div className="settings-body">
            {hostPage && h && !h.connected && (
              <div className="banner warn">
                <span className="grow">
                  {h.downSince
                    ? t('settings.quiet', { host, at: fmtTime(h.downSince) })
                    : t('settings.offline', { host })}
                  {h.error ? `\n${h.error}` : ''}
                </span>
                <button onClick={() => reconnect(host)}>{t('menu.reconnect')}</button>
              </div>
            )}
            {page.k === 'general' && (
              <GeneralPage
                openFile={(path) => openFile('local', path)}
                push={isRemote ? client.push : undefined}
              />
            )}
            {page.k === 'notifications' && <NotificationsPage push={isRemote ? client.push : undefined} />}
            {page.k === 'appearance' && <AppearancePage />}
            {page.k === 'editor' && <EditorPage />}
            {page.k === 'trackers' && <TrackersPage api={tickets} />}
            {page.k === 'hub' && (
              <HubPage
                api={client.hub}
                call={(...x) => client.call(...x)}
              />
            )}
            {page.k === 'devices' && appPages().includes('devices') && (
              <DevicesPage
                api={client.devices}
                hosts={client
                  .hosts()
                  .filter((h) => h.name !== 'local' && h.connected)
                  .map((h) => h.name)}
              />
            )}
            {page.k === 'models' && (
              <Loadout
                call={(...x) => client.call(...x)}
                host={host}
                setup={(a) => go({ k: 'agents' }, host, a)}
              />
            )}
            {hostPage
              && (gone ? (
                <div className="dim">{t('settings.gone')}</div>
              ) : page.k === 'connection' ? (
                <ConnectionPage
                  key={host}
                  client={client}
                  host={host}
                />
              ) : (
                <fieldset
                  className="host-page"
                  disabled={!h!.connected}
                  key={host}
                >
                  {page.k !== 'factory' && page.k !== 'project' && (
                    <HostWarning
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'agents' && (
                    <AgentsPage
                      client={client}
                      h={h!}
                      agent={agent}
                      setAgent={pickAgent}
                      login={(a, device) => guard(() => login(host, a, device))}
                      install={(x, up) => guard(() => install(host, x, up))}
                      openFile={(path) => openFile(host, path)}
                      fileItems={(path) => fileItems(host, path)}
                    />
                  )}
                  {page.k === 'env' && (
                    <EnvPage
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'mcp' && (
                    <McpPage
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'git' && (
                    <GitPage
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'advanced' && (
                    <AdvancedPage
                      client={client}
                      h={h!}
                      install={(x, up) => guard(() => install(host, x, up))}
                      remove={() =>
                        client.removeHost(host).then(
                          () => (setHost(state.hosts[0]?.name ?? 'local'), setPage({ k: 'general' })),
                          (e) => notifyError(e),
                        )
                      }
                    />
                  )}
                  {page.k === 'factory' && (
                    <FactoryPage
                      client={client}
                      h={h!}
                      init={facPick}
                    />
                  )}
                  {page.k === 'project' && proj && (
                    <ProjectPage
                      client={client}
                      host={host}
                      p={proj}
                      workspaces={h!.workspaces.filter((w) => w.projectId === proj.id).length}
                      removed={() => setPage({ k: 'general' })}
                      toEnv={() => go({ k: 'env' })}
                      toFactory={() => (setFacPick(proj.id), go({ k: 'factory' }))}
                    />
                  )}
                </fieldset>
              ))}
          </div>
          <div
            className="settings-foot"
            ref={setFoot}
          />
        </Ctx.Provider>
      </main>
    </div>
  )
}
