import type { Dispatch, RefObject, SetStateAction } from 'react'

// A host's tools from the app: an agent's login and logout, an MCP server's sign-in, a tool's install or update
// (hidden first, a terminal tab when asked), a kit's admin install, and duckdock's own update.
import { isAgent } from '../../agents.ts'
import { hostSignsIn } from '../../client/agent-login.ts'
import {
  hostLoginArgv,
  hostLogoutArgv,
  hostMcpLoginArgv,
  loginDone,
  logoutDone,
  upgradeCmd,
} from '../../client/install.ts'
import { install as hidden, selfUpgrade, type Steps, terminal } from '../../client/installs.ts'
import { loginName, type LoginKind } from '../../client/native.ts'
import { notify, run } from '../../client/notices.ts'
import { loadUpdates } from '../../client/scope.ts'
import { key } from '../../client/store.ts'
import { byHand, hide } from '../../client/update-offer.ts'
import { t } from '../../i18n/index.ts'
import type { Installable } from '../../install-cmd.ts'
import type { Session, ToolStatus } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import type { OpenSettings } from '../main.tsx'
import { hostBrowsing } from '../models.tsx'
import type { Overlay, SignInAsk } from '../overlay.ts'
import { isRemote, tauri } from '../tauri.ts'
import type { TabActs, TermTab } from './tabs.ts'

// What toolActs reads from App, and the tab acts its flows open their terminal tabs with.
type ToolDeps = Pick<TabActs, 'openTab' | 'closeTab' | 'patchTab'> & {
  client: WsClient
  call: WsClient['call']
  tabsRef: RefObject<TermTab[]>
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setSignin: (s: SignInAsk) => void
  settings: OpenSettings
}

export function toolActs(deps: ToolDeps) {
  const { openTab, closeTab, patchTab } = deps
  // Run by the path hostd uses: an agent outside the ssh shell's PATH, or set in its settings, logs in too.
  // relay: its URLs come back as asks (openLink), a remote one's through the host's network; device: codex's device
  // code; target: one of the agent's providers (opencode auth login <id>).
  async function login(host: string, kind: LoginKind, device = false, target?: string) {
    if (
      isAgent(kind)
      && hostSignsIn(
        deps.client.hosts().find((h) => h.name === host),
        kind,
      )
    )
      return deps.setSignin({ host, agent: kind, ...(device && { device }) })
    deps.setOverlay(null)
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
    deps.setOverlay(null)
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
  // A missing tool installed, or one updated (up: the way it was installed), hidden on the host (client/installs.ts):
  // its button spins meanwhile. Failed, this client's or another's: its toast shows the log (the installLog overlay),
  // or the terminal tab (installTerm) where sudo can ask. App hands opSteps to followOps once.
  const log = (k: string) => deps.setOverlay({ k: 'installLog', key: k })
  const opSteps: Steps = { log, term: (host, tool, up) => void run(installTerm(host, tool, up)) }
  const install = (host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) =>
    void run(hidden(deps.client, host, tool, up))
  // The old way, in a terminal tab (sudo and installer prompts work there), at the head of the host's queue (terminal).
  // Then hostd says whether the tool is there; a failed run keeps its tab, which says why. A closed tab kills its run,
  // and its exit (serve's pty.exit) ends the op.
  async function installTerm(host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) {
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
            title: [`tab.${k}`, { tool }],
            argv,
            onExit: exit,
          })
        }),
    )
    if (!deps.tabsRef.current.some((x) => x.id === id)) return
    if (r !== 'ok')
      return (
        patchTab(id, { retry: () => (closeTab(id), installTerm(host, tool, up)) }),
        notify(t(`${k}.${r}`, { tool, host, code }), 'error')
      )
    notify(t(`${k}.ok`, { tool, host }), 'ok')
    if (up) void loadUpdates(deps.client, host, true) // before the page below asks: hostd hands it this check
    closeTab(id)
    deps.settings(isAgent(tool) ? 'agents' : 'host', {
      host,
      ...(isAgent(tool) ? { agent: tool } : { sec: 'tools' }),
    })
  }
  // A newer duckdock by brew, hidden on this machine (local): the update toast shows it run (client/installs.ts SELF).
  // Done: the desktop app starts again as the new one (its relaunch); a browser's serve keeps running the old one, so
  // it says to restart it. Failed: the toast keeps it, with its log and the terminal tab (selfUpdateTerm).
  function selfUpdate(latest: string, brew: 'cask' | 'formula') {
    hide(latest) // the offer taken: a wait for quiet (client/update-offer.ts) runs no second one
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
  // newest. The status bar shows it either way (the loadout's update).
  function checkUpdate() {
    void run(
      deps.client.checkUpdate().then((u) => {
        if (!u) return notify(t('selfUpdate.none', { version: hostBrowsing().version ?? '' }), 'ok')
        const text = t('sbar.updateTip', { version: u.latest })
        if (u.brew && !isRemote)
          notify(text, 'info', { act: { label: t('selfUpdate.install'), run: () => selfUpdate(u.latest, u.brew!) } })
        else notify(byHand(u.latest))
      }),
    )
  }
  // A kit's tool whose install wants an admin's password, in a terminal tab there (argv: hostd's). Then the kit's
  // tools are checked again (kit.rerun); a failed run keeps its tab.
  function kitTerm(host: string, kit: string, tool: string, argv: string[]) {
    deps.setOverlay(null)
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
