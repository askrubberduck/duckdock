// App's terminal tabs: open and close, the agent's native TUI, an event's pager, a login, an install, duckdock's own
// update (hidden first, a tab when asked); and a view's page.
import type { RefObject, Dispatch, SetStateAction } from 'react'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { loginDone, logoutDone, upgradeCmd } from '../../client/install.ts'
import { install as hidden, selfUpgrade, terminal } from '../../client/installs.ts'
import { loginArgv, loginName, logoutArgv, mcpLoginArgv, nativeCmd, type LoginKind } from '../../client/native.ts'
import { readSettings, refreshStatus, loadUpdates } from '../../client/scope.ts'
import { pagerCmd } from '../../client/steps.ts'
import { key, notify, notifyAct, notifyError, type Key } from '../../client/store.ts'
import { byHand, hide } from '../../client/update-offer.ts'
import { t } from '../../i18n/index.ts'
import type { Installable } from '../../install-cmd.ts'
import type { Session, ToolStatus } from '../../protocol.ts'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import type { OpenSettings } from '../main.tsx'
import { run, type Client, type Overlay, type SignInAsk } from '../modals.tsx'
import { hostBrowsing } from '../models.tsx'
import { ok } from '../notices.ts'
import { isRemote, tauri } from '../tauri.ts'
import { viewKey, type ShownView } from '../view.tsx'

// What tabActs reads from App.
export type TabDeps = Pick<WorkspaceState, 'cur'> & {
  nextTab: RefObject<number>
  setView: Dispatch<SetStateAction<string>>
  setTabs: Dispatch<SetStateAction<TermTab[]>>
  client: Client
  call: Client['call']
  tabsRef: RefObject<TermTab[]>
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setSignin: (s: SignInAsk) => void
  settings: OpenSettings
}

export function tabActs(deps: TabDeps) {
  function openTab(t: NewTab) {
    const id = deps.nextTab.current++
    deps.setTabs((ts) => [...ts, { ...t, id }])
    deps.setView(`t${id}`)
    return id
  }
  // A view's page (view.tsx) in its workspace's row; opened again: its tab.
  function openView(v: ShownView) {
    const had = deps.tabsRef.current.find((x) => x.view && viewKey(x.view) === viewKey(v))
    if (had) return deps.setView(`t${had.id}`)
    openTab({ k: null, ws: v.ws && key(v.host, v.ws), host: v.host, title: ['view.cmd', { name: v.name }], view: v })
  }
  function closeTab(id: number) {
    deps.setTabs((ts) => ts.filter((t) => t.id !== id))
    deps.setView((v) => (v === `t${id}` ? 'chat' : v)) // functional: login's onExit holds an old closure
  }
  // Native agent TUI in tmux `dd-<id>-native`. Reclaim only when that tmux session is gone; a detach
  // (or closing the tab) leaves the session released and reopening reattaches.
  async function native(r = deps.cur) {
    if (!r) return
    const {
      host: { name: host },
      session: s,
      key: k,
    } = r
    const rel = await deps.call(host, 'session.release', { session: s.id })
    if (!rel.agentSessionId) {
      await deps.call(host, 'session.reclaim', { session: s.id })
      throw new Error(t('err.noAgentSession'))
    }
    const name = `dd-${s.id}-native`
    const cmd = nativeCmd(s.agent, rel.agentSessionId, rel.exe)
    const id = openTab({
      k,
      host,
      title: ['tab.native', { id: s.id }],
      argv: ['tmux', 'new', '-A', '-s', name, '-c', rel.dir, ...cmd],
      onExit: () =>
        run(
          (async () => {
            const code = await new Promise<number>((res, rej) =>
              deps.client.openPty(host, ['tmux', 'has-session', '-t', name], 80, 24, () => {}, res).catch(rej),
            )
            if (code === 1) {
              await deps.call(host, 'session.reclaim', { session: s.id })
              patchTab(id, { note: ['tab.nativeExited'] })
            } else {
              patchTab(id, { note: ['tab.nativeDetached'] })
              notify(t('toast.nativeDetached', { id: s.id }))
            }
          })(),
        ),
    })
  }
  // An event's part not shown (session.dump), in the host's pager in a terminal tab; closed when the pager quits.
  async function openEvent(seq: number, r = deps.cur) {
    if (!r) return
    const host = r.host.name,
      { path } = await deps.call(host, 'session.dump', { session: r.session.id, seq })
    const id = openTab({
      k: r.key,
      host,
      title: ['tab.event', { seq }],
      argv: pagerCmd(path),
      onExit: (code) => code === 0 && closeTab(id),
    })
  }
  // Run by the path hostd uses: an agent outside the ssh shell's PATH, or set in its settings, logs in too.
  // relay: its URLs come back as asks (openLink), a remote one's through the host's network; device: codex's device
  // code; target: one of the agent's providers (opencode auth login <id>).
  async function login(host: string, kind: LoginKind, device = false, target?: string) {
    if (isAgent(kind) && AGENT_TRAITS[kind].hostLogin)
      return deps.setSignin({ host, agent: kind, ...(device && { device }) })
    deps.setOverlay(null)
    if (isRemote) return notify(t('devices.refused', { what: `${loginName(kind)} login` }), 'error') // a terminal tab
    const [st, hs] = await Promise.all([
      deps.call(host, 'host.status', {}).catch(() => null),
      kind === 'gh' ? null : readSettings(deps.call, host).catch(() => null),
    ])
    const agent = loginName(kind)
    const id = openTab({
      k: null,
      host,
      title: ['tab.login', { agent, host }],
      argv: loginArgv(kind, hs?.host, st?.tools[kind]?.path, device, target),
      relay: true,
      // A failed login keeps its tab, whose output is the only diagnostics. Closing the tab kills the login; serve
      // still reports that exit, which is not a result (tabsRef: the closure's tabs are stale).
      onExit: (code) =>
        run(
          (async () => {
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            const r = await loginDone(deps.client, host, kind, code, target)
            if (!deps.tabsRef.current.some((x) => x.id === id)) return // closed while it was checked
            if (r === 'lost') return notify(t('login.lost', { agent, host }), 'error')
            // Done: back where it was (the toast says so), not into Settings › Agents.
            if (r === 'ok') return (ok(t('login.ok', { agent, host })), closeTab(id))
            patchTab(id, { retry: () => (closeTab(id), login(host, kind, device, target)) })
            notify(t(`login.${r}`, { agent, host, code }), 'error')
          })(),
        ),
    })
  }
  // Its CLI's logout in a terminal tab (opencode and gh pick the account there). A failed one keeps its tab.
  async function logout(host: string, kind: LoginKind, target?: string) {
    deps.setOverlay(null)
    if (isRemote) return notify(t('devices.refused', { what: `${loginName(kind)} logout` }), 'error') // a terminal tab
    const [st, hs] = await Promise.all([
      deps.call(host, 'host.status', {}).catch(() => null),
      kind === 'gh' ? null : readSettings(deps.call, host).catch(() => null),
    ])
    const agent = loginName(kind)
    const id = openTab({
      k: null,
      host,
      title: ['tab.logout', { agent, host }],
      argv: logoutArgv(kind, hs?.host, st?.tools[kind]?.path, target),
      onExit: (code) =>
        run(
          (async () => {
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            const r = await logoutDone(deps.client, host, kind, code, target)
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            if (r === 'ok') return (ok(t('logout.ok', { agent, host })), closeTab(id))
            patchTab(id, { retry: () => (closeTab(id), logout(host, kind, target)) })
            notify(t(`logout.${r}`, { agent, host, code }), 'error')
          })(),
        ),
    })
  }
  // A missing tool installed, or one updated (up: the way it was installed), hidden on the host (client/installs.ts):
  // its button spins meanwhile. Done: the host's status read again. Failed: its toast shows the log
  // (the installLog overlay), or the terminal tab (installTerm) where sudo can ask.
  const acts = (done: () => unknown, term: () => unknown) => ({
    done,
    log: (k: string) => deps.setOverlay({ k: 'installLog', key: k }),
    term: () => void run(Promise.resolve(term())),
  })
  function install(host: string, tool: Installable, up?: { via?: ToolStatus['via'] }, back = host) {
    const a = acts(
      () => refreshStatus(deps.call, host),
      () => installTerm(host, tool, up, back),
    )
    void run(hidden(deps.client, host, tool, up, a))
  }
  // The old way, in a terminal tab (sudo and installer prompts work there), at the head of the host's queue (terminal).
  // Then hostd says whether the tool is there; a failed run keeps its tab, which says why. A closed tab kills its run,
  // and its exit (serve's pty.exit) ends the op.
  // back: the host Settings was on (its Agents page lists every host), opened again there; else the tool's own.
  async function installTerm(host: string, tool: Installable, up?: { via?: ToolStatus['via'] }, back = host) {
    const k = up ? 'update' : 'install'
    let id = -1
    const { r, code } = await terminal(
      deps.client,
      host,
      tool,
      !!up,
      (argv) =>
        new Promise<number>((exit) => {
          deps.setOverlay(null)
          id = openTab({
            k: null,
            host,
            title: [`tab.${k}`, { tool, host }],
            argv,
            onExit: exit,
          })
        }),
    )
    if (!deps.tabsRef.current.some((x) => x.id === id)) return
    if (r !== 'ok')
      return (
        patchTab(id, { retry: () => (closeTab(id), installTerm(host, tool, up, back)) }),
        notify(t(`${k}.${r}`, { tool, host, code }), 'error')
      )
    ok(t(`${k}.ok`, { tool, host }))
    if (up) void loadUpdates(deps.client, host, true) // before the page below asks: hostd hands it this check
    closeTab(id)
    deps.settings(isAgent(tool) ? 'agents' : 'host', {
      host: isAgent(tool) ? back : host,
      ...(isAgent(tool) ? { agent: tool } : { sec: 'tools' }),
    })
  }
  // A newer duckdock by brew, hidden on this machine (local): the update toast shows it run (client/installs.ts SELF).
  // Done: the desktop app starts again as the new one (its relaunch); a browser's serve keeps running the old one, so
  // it says to restart it. Failed: the toast keeps it, with its log and the terminal tab (selfUpdateTerm).
  function selfUpdate(latest: string, brew: 'cask' | 'formula') {
    hide(latest) // the offer taken: a wait for quiet (client/update-offer.ts) runs no second one
    const a = acts(
      () => restart(latest),
      () => selfUpdateTerm(latest, brew),
    )
    void run(selfUpgrade(deps.client, latest, brew, a))
  }
  const restart = (latest: string) =>
    tauri
      ? void tauri.invoke('relaunch').catch((e) => notify(String(e), 'error'))
      : ok(t('selfUpdate.restartServe', { version: latest }))
  // The same in a terminal tab; failed: the tab stays.
  function selfUpdateTerm(latest: string, brew: 'cask' | 'formula') {
    const id = openTab({
      k: null,
      host: 'local',
      title: ['tab.selfUpdate', { version: latest }],
      argv: upgradeCmd(brew),
      onExit: (code) => {
        if (code !== 0) {
          patchTab(id, { retry: () => (closeTab(id), selfUpdateTerm(latest, brew)) })
          return notify(t('selfUpdate.failed', { code }), 'error')
        }
        if (!tauri) closeTab(id)
        restart(latest)
      },
    })
  }
  // The tap asked now (Settings › About, the palette): a newer one is offered with its install, else this one is the
  // newest. The status bar shows it either way (the loadout's update).
  function checkUpdate() {
    void run(
      deps.client.checkUpdate().then((u) => {
        if (!u) return ok(t('selfUpdate.none', { version: hostBrowsing().version ?? '' }))
        const text = t('sbar.updateTip', { version: u.latest })
        if (u.brew && !isRemote) notifyAct(text, 'info', t('selfUpdate.install'), () => selfUpdate(u.latest, u.brew!))
        else notify(byHand(u.latest))
      }),
    )
  }
  const patchTab = (id: number, p: Partial<TabBase>) =>
    deps.setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  // A kit's tool whose install wants an admin's password, in a terminal tab there (argv: hostd's). Then the kit's
  // tools are checked again (kit.rerun); a failed run keeps its tab.
  function kitTerm(host: string, kit: string, tool: string, argv: string[]) {
    deps.setOverlay(null)
    const id = openTab({
      k: null,
      host,
      title: ['tab.install', { tool, host }],
      argv,
      onExit: (code) =>
        run(
          deps.call(host, 'kit.rerun', { name: kit }).then(() => {
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            if (code !== 0) return patchTab(id, { retry: () => (closeTab(id), kitTerm(host, kit, tool, argv)) })
            closeTab(id)
          }),
        ),
    })
  }
  // An MCP server's sign-in (Session.mcp's auth) by the chat's agent CLI, in its workspace; signed in, the running agent
  // starts that server again. A failed one keeps its tab, as a login's.
  async function mcpLogin(host: string, s: Session, server: string) {
    if (isRemote) return notify(t('devices.refused', { what: `${s.agent} mcp login` }), 'error') // a terminal tab
    const [st, hs] = await Promise.all([
      deps.call(host, 'host.status', {}).catch(() => null),
      readSettings(deps.call, host).catch(() => null),
    ])
    const id = openTab({
      k: null,
      host,
      title: ['tab.mcpLogin', { server, host }],
      argv: mcpLoginArgv(s.agent, hs?.host, s.workspace.dir, server, st?.tools[s.agent]?.path),
      relay: true,
      onExit: (code) => {
        if (code !== 0) return
        closeTab(id)
        void deps.call(host, 'session.mcpRestart', { session: s.id, server }).catch(notifyError)
      },
    })
  }
  return {
    closeTab,
    openView,
    native,
    openEvent,
    login,
    logout,
    mcpLogin,
    install,
    kitTerm,
    selfUpdate,
    checkUpdate,
    patchTab,
  }
}
export type TabActs = ReturnType<typeof tabActs>

// k null: not tied to a chat (agent login), shown in every workspace; ws: shown in that workspace only (a view's).
// title/note as t() arguments, rendered with the current language
type Msg = Parameters<typeof t>

// retry: offered next to the exit note (a failed login or install).
type TabBase = {
  k: Key | null
  ws?: Key | null
  host: string
  title: Msg
  note?: Msg
  onExit?: (code: number) => void
  retry?: () => void
}
// A terminal's command, or a view's page instead.
type TabBody = { argv: string[]; relay?: boolean; view?: never } | { view: ShownView; argv?: never; relay?: never }
type NewTab = TabBase & TabBody
export type TermTab = NewTab & { id: number }
