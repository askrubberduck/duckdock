// A host's tools from the app: an agent's login and logout, an MCP server's sign-in, a tool's install or update
// (hidden first, a terminal tab when asked), a kit's admin install, and duckdock's own update.
import type { RefObject } from 'react'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { loginName, type LoginKind } from '../../client/agents/native.ts'
import {
  hostLoginArgv,
  hostLogoutArgv,
  hostMcpLoginArgv,
  loginDone,
  logoutDone,
  upgradeCmd,
} from '../../client/installs/install.ts'
import { install as hidden, selfUpgrade, type Steps, terminal, toolName } from '../../client/installs/installs.ts'
import { byHand, hide } from '../../client/installs/update-offer.ts'
import { notify, run } from '../../client/notices.ts'
import { loadUpdates } from '../../client/scope.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import { type AcpId, isAcpId, type Session, type ToolStatus } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import type { OpenSettings, SetDialog, SetScreen } from '../overlay.ts'
import { hostBrowsing } from '../shared-prefs.ts'
import { isRemote, tauri } from '../tauri.ts'
import type { TabActs, TermTab } from './tabs.ts'

// What toolActs reads from App, and the tab acts its flows open their terminal tabs with.
type ToolDeps = Pick<TabActs, 'openTab' | 'closeTab' | 'patchTab'> & {
  client: WsClient
  call: WsClient['call']
  tabsRef: RefObject<TermTab[]>
  setScreen: SetScreen
  setDialog: SetDialog
  settings: OpenSettings
}

export function toolActs(deps: ToolDeps) {
  const { openTab, closeTab, patchTab } = deps
  // Run by the path hostd uses: an agent outside the ssh shell's PATH, or set in its settings, logs in too.
  // relay: its URLs come back as asks (openLink), a remote one's through the host's network; device: codex's device
  // code; target: one of the agent's providers (opencode auth login <id>).
  async function login(host: string, kind: LoginKind | AcpId, device = false, target?: string) {
    // hostd runs its sign-in, else its CLI logs in in a terminal
    if (isAgent(kind) && AGENT_TRAITS[kind].hostLogin)
      return deps.setDialog({ k: 'signIn', host, agent: kind, ...(device && { device }) })
    deps.setScreen(null)
    if (isRemote) return notify(t('devices.refused', { what: `${loginName(kind)} login` }), 'error') // a terminal tab
    const argv = await hostLoginArgv(deps.call, host, kind, device, target)
    const agent = loginName(kind)
    const id = openTab({
      k: null,
      host,
      title: ['tab.login', { agent }],
      argv,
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
            if (r === 'ok') return (notify(t('login.ok', { agent, host }), 'ok'), closeTab(id))
            patchTab(id, { retry: () => (closeTab(id), login(host, kind, device, target)) })
            notify(t(`login.${r}`, { agent, host, code }), 'error')
          })(),
        ),
    })
  }
  // Its CLI's logout in a terminal tab (opencode and gh pick the account there). A failed one keeps its tab.
  async function logout(host: string, kind: LoginKind, target?: string) {
    deps.setScreen(null)
    if (isRemote) return notify(t('devices.refused', { what: `${loginName(kind)} logout` }), 'error') // a terminal tab
    const argv = await hostLogoutArgv(deps.call, host, kind, target)
    const agent = loginName(kind)
    const id = openTab({
      k: null,
      host,
      title: ['tab.logout', { agent }],
      argv,
      onExit: (code) =>
        run(
          (async () => {
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            const r = await logoutDone(deps.client, host, kind, code, target)
            if (!deps.tabsRef.current.some((x) => x.id === id)) return
            if (r === 'ok') return (notify(t('logout.ok', { agent, host }), 'ok'), closeTab(id))
            patchTab(id, { retry: () => (closeTab(id), logout(host, kind, target)) })
            notify(t(`logout.${r}`, { agent, host, code }), 'error')
          })(),
        ),
    })
  }
  // A missing tool installed, or one updated (up: the way it was installed), hidden on the host (client/installs/installs.ts):
  // its button spins meanwhile. Failed, this client's or another's: its toast shows the log (the installLog dialog),
  // or the terminal tab (installTerm) where sudo can ask. App hands opSteps to followOps once.
  const log = (k: string) => deps.setDialog({ k: 'installLog', key: k })
  const opSteps: Steps = { log, term: (host, tool, up) => void run(installTerm(host, tool, up)) }
  const install = (host: string, tool: Updatable, up?: { via?: ToolStatus['via'] }) =>
    void run(hidden(deps.client, host, tool, up))
  // The old way, in a terminal tab (sudo and installer prompts work there), at the head of the host's queue (terminal).
  // Then hostd says whether the tool is there; a failed run keeps its tab, which says why. A closed tab kills its run,
  // and its exit (serve's pty.exit) ends the op.
  async function installTerm(host: string, tool: Updatable, up?: { via?: ToolStatus['via'] }) {
    const k = up ? 'update' : 'install',
      name = toolName(tool),
      agent = isAgent(tool) || isAcpId(tool) ? tool : undefined
    let id = -1
    const { r, code } = await terminal(
      deps.client,
      host,
      tool,
      !!up,
      (argv) =>
        new Promise<number>((exit) => {
          deps.setScreen(null)
          id = openTab({
            k: null,
            host,
            title: [`tab.${k}`, { tool: name }],
            argv,
            onExit: exit,
          })
        }),
    )
    if (!deps.tabsRef.current.some((x) => x.id === id)) return
    if (r !== 'ok')
      return (
        patchTab(id, { retry: () => (closeTab(id), installTerm(host, tool, up)) }),
        notify(t(`${k}.${r}`, { tool: name, host, code }), 'error')
      )
    notify(t(`${k}.ok`, { tool: name, host }), 'ok')
    if (up) void loadUpdates(deps.client, host, true) // before the page below asks: hostd hands it this check
    closeTab(id)
    deps.settings(agent ? 'agents' : 'host', { host, ...(agent ? { agent } : { sec: 'tools' }) })
  }
  // A newer duckdock by brew, hidden on this machine (local): the update toast shows it run (client/installs/installs.ts SELF).
  // Done: the desktop app starts again as the new one (its relaunch); a browser's serve keeps running the old one, so
  // it says to restart it. Failed: the toast keeps it, with its log and the terminal tab (selfUpdateTerm).
  function selfUpdate(latest: string, brew: 'cask' | 'formula') {
    hide(latest) // the offer taken: a wait for quiet (client/installs/update-offer.ts) runs no second one
    const a = { done: () => restart(latest), log, term: () => selfUpdateTerm(latest, brew) }
    void run(selfUpgrade(deps.client, latest, brew, a))
  }
  const restart = (latest: string) =>
    tauri
      ? void tauri.invoke('relaunch').catch((e) => notify(String(e), 'error'))
      : notify(t('selfUpdate.restartServe', { version: latest }), 'ok')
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
  // newest.
  function checkUpdate() {
    void run(
      deps.client.checkUpdate().then((u) => {
        if (!u) return notify(t('selfUpdate.none', { version: hostBrowsing().version ?? '' }), 'ok')
        const text = t('sbar.updateTip', { version: u.latest })
        if (u.brew && !isRemote)
          notify(text, 'info', { act: { label: t('selfUpdate.install'), run: () => selfUpdate(u.latest, u.brew!) } })
        else if (u.dmg && !isRemote)
          notify(byHand(u), 'info', { act: { label: t('selfUpdate.download'), run: () => links.app(u.dmg!) } })
        else notify(byHand({ latest: u.latest }))
      }),
    )
  }
  // A kit's tool whose install wants an admin's password, in a terminal tab there (argv: hostd's). Then the kit's
  // tools are checked again (kit.rerun); a failed run keeps its tab.
  function kitTerm(host: string, kit: string, tool: string, argv: string[]) {
    deps.setScreen(null)
    const id = openTab({
      k: null,
      host,
      title: ['tab.install', { tool }],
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
    if (!isAgent(s.agent)) return
    const argv = await hostMcpLoginArgv(deps.call, host, s.agent, s.workspace.dir, server)
    const id = openTab({
      k: null,
      ws: key(host, s.workspace.id),
      host,
      title: ['tab.mcpLogin', { server, host }],
      argv,
      relay: true,
      onExit: (code) => {
        if (code !== 0) return
        closeTab(id)
        void deps.call(host, 'session.mcpRestart', { session: s.id, server }).catch(notify)
      },
    })
  }
  return { login, logout, mcpLogin, install, opSteps, kitTerm, selfUpdate, checkUpdate }
}
export type ToolActs = ReturnType<typeof toolActs>
