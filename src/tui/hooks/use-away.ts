import { type useRenderer } from '@opentui/react'
import { useEffect, useState } from 'react'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { accountLine, loginHow, signIn } from '../../client/agents/login.ts'
import { type LoginKind, loginName } from '../../client/agents/native.ts'
import { hostBrowse } from '../../client/hosts/browse.ts'
import { findBrowser } from '../../client/hosts/browser.ts'
import { loginLog } from '../../client/hosts/held.ts'
import { type Ask as LoginAsk } from '../../client/hosts/login.ts'
import {
  hostLoginArgv,
  hostLogoutArgv,
  hostMcpLoginArgv,
  loginDone,
  logoutDone,
  upgradeCmd,
} from '../../client/installs/install.ts'
import { followOps, install as hidden, selfUpgrade, terminal, toolName } from '../../client/installs/installs.ts'
import { hide } from '../../client/installs/update-offer.ts'
import { notify, run } from '../../client/notices.ts'
import { readOpenLinks } from '../../client/prefs.ts'
import { loadUpdates } from '../../client/scope.ts'
import { flushSeen } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import { type AcpId, type AgentKind, type LoginWays, type Session, type ToolStatus } from '../../protocol.ts'
import { copyText, openUrl } from '../clip.ts'
import { type Pop } from '../items/pop.ts'
import { watchdogAway } from '../watchdog.ts'
import { type Links } from './use-links.ts'
import { type Nav } from './use-nav.ts'

// Away: the TUI suspended for a login, an install, a shell or an editor.
// xterm's title stack (Terminal.app, iTerm2; ignored elsewhere): the TUI's title is undone on exit.
export const PUSH_TITLE = '\x1b[22;0t',
  POP_TITLE = '\x1b[23;0t'
type AwayModel = Pick<Nav, 'later' | 'setPop'>
  & Pick<Links, 'linkWays'> & {
    call: Client['call']
    client: Client
    r: ReturnType<typeof useRenderer>
    late: { leaveTick: () => void }
  }
export function useAway(m: AwayModel) {
  const { call, client, linkWays, r, later, setPop } = m
  const { leaveTick } = m.late
  const [away, setAway] = useState(false) // suspended for a login, shell or editor
  async function suspended<T>(fn: () => Promise<T>): Promise<T> {
    setAway(true)
    leaveTick() // before the effect sees away: no frame into the child's terminal
    watchdogAway(true)
    await r.suspend() // its teardown clears the title: then the one from before the TUI, kept for the next exit
    process.stdout.write(`${POP_TITLE}${PUSH_TITLE}`)
    try {
      return await fn()
    } finally {
      await r.resume()
      watchdogAway(false)
      setAway(false)
    }
  }

  // A login row in the host popup (the agents, GitHub; codex's device code, remote), as the app's login tab: in this
  // terminal, relayed (client/hosts/login.ts). The terminal is the login's while it runs, so it asks how its page opens first
  // (unless the prefs say); through the host only for a remote one.
  // host.status then says whether it took (retried: the CLI may write its credentials late).
  // A sign-in hostd runs (client/agents/login.ts): a popup of its page and code, shown again as it goes; o opens the
  // page, c copies the code, x cancels it. esc (or any other key) only hides it: the sign-in runs on to its end or its
  // 15 minutes, and its host's row (signing, by host and agent) shows it again. Its end: the account it signed in to.
  const [signing, setSigning] = useState<ReadonlyMap<string, { code?: string; show: () => void }>>(new Map())
  // An agent that takes account kinds (AGENT_TRAITS.loginWays) asks for one first: a digit picks it.
  function hostSignIn(host: string, agent: AgentKind, device: boolean, ways?: LoginWays) {
    const offers = AGENT_TRAITS[agent].loginWays
    if (!ways && (offers.console || offers.sso)) {
      const kinds: [string, LoginWays][] = [
        [t('signin.subscription'), {}],
        ...(offers.console ? [['Console', { console: true }] as [string, LoginWays]] : []),
      ]
      const all = [
        ...kinds,
        ...(offers.sso ? kinds.map(([l, w]): [string, LoginWays] => [`${l} · SSO`, { ...w, sso: true }]) : []),
      ]
      return setPop((m) => ({
        up: m ?? undefined,
        k: 'choose',
        title: t('signin.title', { agent, host }),
        text: all.map(([l], i) => `${i + 1}  ${l}`).join('\n'),
        opts: Object.fromEntries(all.map(([, w], i) => [String(i + 1), () => hostSignIn(host, agent, device, w)])),
        hint: t('tui.signinWays', { n: all.length }),
        at: Date.now(),
      }))
    }
    const how = loginHow(host, device, !process.env.SSH_CONNECTION),
      k = `${host}/${agent}`
    let last: Pop | null = null, // its latest popup, on screen unless hidden
      hidden = false,
      opened = false,
      code: string | undefined
    const ended = Promise.withResolvers<void>() // a pick (o, c) keeps the popup till then
    const keep = (on: boolean) =>
      setSigning((m) => {
        const n = new Map(m)
        on ? n.set(k, { ...(code && { code }), show: again }) : n.delete(k)
        return n
      })
    const title = t('signin.title', { agent, host })
    // its popup by its title (setPop may have nested it under the menu it came from: a copy)
    const isMine = (m: Pop | null) => m?.k === 'choose' && m.title === title
    // a later state where its popup is, its up kept; false: not on screen (hidden, or another popup over it)
    const show = (p: Pop | null) => {
      last = p
      if (hidden) return false
      let landed = false
      setPop((m) => (isMine(m) ? ((landed = true), p && { ...p, up: m!.up }) : m))
      return landed
    }
    const again = () => ((hidden = false), keep(false), setPop(last))
    const hide = () => ((hidden = true), keep(true)) // esc
    const stop = () => (cancel(), ended.resolve(), keep(false)) // x
    const cancel = signIn(
      client,
      host,
      agent,
      how,
      (s) => {
        if (s.state === 'done' || s.state === 'failed') {
          ended.resolve()
          keep(false)
          const ok = s.state === 'done',
            who = ok && s.account ? accountLine(s.account) : ''
          const text = [t('signin.ok'), who].filter(Boolean).join('\n')
          if (ok && show({ k: 'choose', title, text, opts: {}, hint: t('tui.signinDone'), at: Date.now() })) return
          show(null)
          return notify(
            ok
              ? [t('signin.ok'), who].filter(Boolean).join(' ')
              : `${t('signin.failed')}${s.error ? `: ${s.error}` : ''}`,
            ok ? 'ok' : 'error',
          )
        }
        if (s.state === 'asking')
          return void setPop(
            (last = { k: 'choose', title, text: t('signin.start'), opts: { x: stop }, at: Date.now(), onClose: hide }),
          )
        if (s.state === 'checking')
          return void show({
            k: 'choose',
            title,
            text: t('signin.checking'),
            opts: { x: stop },
            at: Date.now(),
            onClose: hide,
          })
        code = s.code
        // a code page works from any machine: opened here as a local browser sign-in is, unless this TUI runs over ssh
        if ((how === 'browser' || (s.send && !process.env.SSH_CONNECTION)) && !opened)
          ((opened = true), void openUrl(s.url))
        const send = s.send
        // p: the page's code typed in a line under it; sent, the popup shows the check
        const paste =
          send
          && (() =>
            setPop((m) => ({
              k: 'rename',
              text: t('signin.codeField'),
              q: '',
              up: m ?? undefined,
              save: async (v: string) => void (v.trim() && (send(v.trim()), again())),
            })))
        // h through a remote host (its browser here, proxied: the page sees the host), o this machine's browser
        const ways = linkWays(
          s.url,
          host !== 'local' && findBrowser() ? () => run(hostBrowse(host, s.url, undefined, loginLog)) : undefined,
        )
        const pick = (go: () => unknown) => () => (go(), ended.promise)
        show({
          k: 'choose',
          title,
          text: [
            t(send ? 'signin.paste' : s.code ? 'signin.device' : 'signin.browser'),
            '',
            s.url,
            ...(s.code ? ['', `    ${s.code}`] : []),
            '',
            t('signin.wait'),
          ].join('\n'),
          opts: {
            ...(ways.h && { h: pick(ways.h) }),
            o: pick(ways.b),
            ...(s.code && { c: pick(() => void copyText(s.code!)) }),
            ...(paste && { p: paste }),
            x: stop,
          },
          onClose: hide,
          hint: t(`tui.signinKeys${s.code ? 'Code' : paste ? 'Paste' : ''}${ways.h ? 'Host' : ''}`, { host }),
          at: Date.now(),
        })
        if (hidden) keep(true) // its row's code
      },
      ways,
    )
  }
  async function login(host: string, kind: LoginKind | AcpId, device = false) {
    // hostd runs its sign-in, else its CLI logs in in a terminal
    if (isAgent(kind) && AGENT_TRAITS[kind].hostLogin) return hostSignIn(host, kind, device)
    const l = later() // the ask under the host popup
    const cmd = await hostLoginArgv(call, host, kind, device)
    return relayed(l, host, loginName(kind), (relay) => loggedIn(host, kind, cmd, relay))
  }
  // A CLI login's pages (an agent's, an MCP server's): opened as the prefs say, else asked first (l: the ask's place,
  // taken before any await). h through the host, a remote one's only.
  function relayed(
    l: ReturnType<typeof later>,
    host: string,
    agent: string,
    go: (relay: LoginAsk) => Promise<unknown>,
  ) {
    const m = readOpenLinks(),
      remote = host !== 'local',
      h = remote && !!findBrowser()
    const via =
      (how: 'h' | 'b' | 'c'): LoginAsk =>
      (u, viaHost) =>
        void linkWays(u, () => run(viaHost()))[how]?.()
    if (m !== 'ask') return go(via(m === 'host' && remote ? 'h' : 'b'))
    const pick = (how: 'h' | 'b' | 'c') => () => run(go(via(how)))
    l.open({
      k: 'choose',
      up: l.up,
      at: Date.now(),
      text: t('tui.loginAsk', { agent, host }),
      hint: t(h ? 'tui.openKeys' : 'tui.openKeysLocal', { host }),
      opts: { ...(h && { h: pick('h') }), b: pick('b'), c: pick('c') },
    })
  }
  async function loggedIn(host: string, kind: LoginKind | AcpId, argv: string[], relay?: LoginAsk) {
    const agent = loginName(kind)
    let code = -1
    await suspended(async () => void (code = await client.interactive(host, argv, relay)))
    const r = await loginDone(client, host, kind, code)
    notify(r === 'ok' ? t('login.ok', { agent, host }) : `✕ ${t(`login.${r}`, { agent, host, code })}`)
  }

  // An MCP server's sign-in (Session.mcp's auth) by the chat's agent CLI, in this terminal in its workspace, its pages
  // opened as the prefs say (relayed); signed in, the running agent starts that server again.
  async function mcpLogin(host: string, s: Session, server: string) {
    if (!isAgent(s.agent)) return
    const l = later()
    const argv = await hostMcpLoginArgv(call, host, s.agent, s.workspace.dir, server)
    return relayed(l, host, server, async (relay) => {
      let code = -1
      await suspended(async () => void (code = await client.interactive(host, argv, relay)))
      if (code !== 0) return notify(`✕ ${t('mcp.loginFailed', { server, host, code })}`)
      await run(call(host, 'session.mcpRestart', { session: s.id, server }))
    })
  }

  // A logout row in the host popup: its CLI's logout in this terminal (opencode and gh pick the account there).
  async function logout(host: string, kind: LoginKind) {
    const argv = await hostLogoutArgv(call, host, kind)
    const agent = loginName(kind)
    let code = -1
    await suspended(async () => void (code = await client.interactive(host, argv)))
    const r = await logoutDone(client, host, kind, code)
    notify(r === 'ok' ? t('logout.ok', { agent, host }) : `✕ ${t(`logout.${r}`, { agent, host, code })}`)
  }

  // A row in the host popup per missing tool, and per newer version (up: the way it was installed): its install or
  // update hidden (client/installs/installs.ts), its row spinning meanwhile; then hostd re-reads its login PATH and says whether
  // the tool is there. Failed, this client's or another's: its toast and row open the log popup, or it runs the old
  // way (installTerm). Its steps go to followOps once.
  const log = (k: string) => setPop({ k: 'log', key: k })
  useEffect(() => followOps(client, { log, term: (host, tool, up) => void run(installTerm(host, tool, up)) }), [])
  const install = (host: string, tool: Updatable, up?: { via?: ToolStatus['via'] }) => hidden(client, host, tool, up)
  // The same in this terminal (sudo prompts work), the TUI suspended, at the head of the host's queue (terminal).
  async function installTerm(host: string, tool: Updatable, up?: { via?: ToolStatus['via'] }) {
    const k = up ? 'update' : 'install',
      name = toolName(tool)
    const { r, code } = await terminal(client, host, tool, !!up, async (argv) => {
      let code = -1
      await suspended(async () => void (code = await client.interactive(host, argv)))
      return code
    })
    notify(r === 'ok' ? t(`${k}.ok`, { tool: name, host }) : `✕ ${t(`${k}.${r}`, { tool: name, host, code })}`)
    if (up) await loadUpdates(client, host, true)
  }

  // A newer duckdock by brew, hidden (the update box shows it run); done, the TUI quits and says to start the new one.
  // Failed: the update box offers Retry, the log and this terminal (selfUpdateTerm).
  async function selfUpdate(latest: string, brew: 'cask' | 'formula') {
    hide(latest) // the offer taken: a wait for quiet (client/installs/update-offer.ts) runs no second one
    await selfUpgrade(client, latest, brew, {
      done: () => quit(latest),
      log,
      term: () => void run(selfUpdateTerm(latest, brew)),
    })
  }
  async function selfUpdateTerm(latest: string, brew: 'cask' | 'formula') {
    let code = -1
    await suspended(async () => void (code = await client.interactive('local', upgradeCmd(brew))))
    if (code !== 0) return notify(`✕ ${t('selfUpdate.failed', { code })}`)
    quit(latest)
  }
  function quit(latest: string) {
    process.on('exit', () => process.stdout.write(`${t('tui.selfUpdate.done', { version: latest })}\n`))
    flushSeen()
    r.destroy() // the destroy listener exits
  }

  return { away, suspended, login, logout, mcpLogin, install, selfUpdate, signing }
}
export type Away = ReturnType<typeof useAway>
