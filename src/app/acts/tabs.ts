// App's tabs in the main area: open and close, the agent's native TUI, an event's pager, a view's page and a
// workspace's file. A host's tool flows (tools.ts) open theirs through openTab.
import type { RefObject, Dispatch, SetStateAction } from 'react'

import { artName } from '../../client/artifacts.ts'
import { nativeCmd } from '../../client/native.ts'
import { pagerCmd } from '../../client/steps.ts'
import { key, notify, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { ProjectId, WorkspaceId } from '../../protocol.ts'
import { tmuxHas, tmuxNew } from '../../tmux.ts'
import type { TabFile } from '../file-view.tsx'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { run, type Client } from '../modals.tsx'
import { viewKey, type ShownView } from '../view.tsx'

// What tabActs reads from App.
type TabDeps = Pick<WorkspaceState, 'cur'> & {
  nextTab: RefObject<number>
  setView: Dispatch<SetStateAction<string>>
  setTabs: Dispatch<SetStateAction<TermTab[]>>
  client: Client
  call: Client['call']
  tabsRef: RefObject<TermTab[]>
}

export function tabActs(deps: TabDeps) {
  function openTab(t: NewTab) {
    const id = deps.nextTab.current++
    deps.setTabs((ts) => [...ts, { ...t, id }])
    deps.setView(`t${id}`)
    return id
  }
  // The tab that is already open, else a new one.
  const showTab = (had: TermTab | undefined, t: NewTab) => void (had ? deps.setView(`t${had.id}`) : openTab(t))
  // A view's page (view.tsx) in its workspace's row; opened again: its tab.
  function openView(v: ShownView) {
    const had = deps.tabsRef.current.find((x) => x.view && viewKey(x.view) === viewKey(v))
    showTab(had, {
      k: null,
      ws: v.ws && key(v.host, v.ws),
      host: v.host,
      title: ['view.cmd', { name: v.name }],
      view: v,
    })
  }
  // A workspace's file or artifact (file-view.tsx) in its workspace's row; opened again: its tab, with what the
  // last open knew (an artifact's note, its chat). A file without a tab takes the workspace's one preview tab (pin
  // keeps a tab: a double click on its row), else opens one.
  function openFile(host: string, ws: WorkspaceId, file: TabFile, pin = false) {
    const k = key(host, ws)
    const mine = deps.tabsRef.current.filter((x) => x.ws === k && x.file)
    const same = mine.find((x) => x.file?.path === file.path),
      had = same ?? mine.find((x) => x.preview)
    // a path's link or the file tree knows no artifact: the tab keeps its own, with its comments
    if (same?.file) file = { ...same.file, ...file }
    const title: Msg = ['tab.file', { name: artName(file) ?? file.path }]
    if (!had) return void openTab({ k: null, ws: k, host, title, file, preview: !pin })
    deps.setTabs((ts) =>
      ts.map((x) => (x.id === had.id && x.file ? { ...x, title, file, preview: x.preview && !pin } : x)),
    )
    deps.setView(`t${had.id}`)
  }
  const pinTab = (id: number) => patchTab(id, { preview: false })
  // A PR of the workspace's project (pr-page.tsx) in its workspace's one PR tab: another PR takes that tab.
  function openPr(host: string, ws: WorkspaceId, project: ProjectId, number: number) {
    const k = key(host, ws),
      title: Msg = ['tab.pr', { n: number }]
    const had = deps.tabsRef.current.find((x) => x.ws === k && x.pr)
    if (had)
      deps.setTabs((ts) => ts.map((x) => (x.id === had.id && x.pr ? { ...x, title, pr: { project, number } } : x)))
    showTab(had, { k: null, ws: k, host, title, pr: { project, number } })
  }
  // A workspace's one All changes tab.
  function openChanges(host: string, ws: WorkspaceId) {
    const k = key(host, ws)
    showTab(
      deps.tabsRef.current.find((x) => x.ws === k && x.changes),
      { k: null, ws: k, host, title: ['diff.allChanges'], changes: true },
    )
  }
  // A shown file's tab gives the view to its workspace's next open file (else the one before), not to the chat. ids:
  // all at once (the bar's Files ×), as tabsRef lags a render behind.
  function closeTab(...ids: number[]) {
    const tabs = deps.tabsRef.current,
      gone = (t: TermTab) => ids.includes(t.id),
      x = tabs.find(gone),
      files = x?.file ? tabs.filter((t) => t.file && t.ws === x.ws) : []
    deps.setTabs((ts) => ts.filter((t) => !gone(t)))
    // functional: login's onExit holds an old closure
    deps.setView((v) => {
      if (!tabs.some((t) => gone(t) && `t${t.id}` === v)) return v
      const i = files.findIndex((t) => `t${t.id}` === v),
        next = i < 0 ? undefined : [...files.slice(i + 1), ...files.slice(0, i).reverse()].find((t) => !gone(t))
      return next ? `t${next.id}` : 'chat'
    })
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
      argv: tmuxNew(name, rel.dir, cmd),
      // -1: the connection ended (the tab closed, ssh dropped), so tmux is asked; any other code is the agent's own end
      onExit: (exited) =>
        run(
          (async () => {
            const gone =
              exited !== -1
              || (await new Promise<number>((res, rej) =>
                deps.client.openPty(host, tmuxHas(name), 80, 24, () => {}, res).catch(rej),
              )) === 1
            if (gone) {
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
  const patchTab = (id: number, p: Partial<TabBase>) =>
    deps.setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  return {
    openTab,
    closeTab,
    openView,
    openFile,
    pinTab,
    openPr,
    openChanges,
    native,
    openEvent,
    patchTab,
  }
}
export type TabActs = ReturnType<typeof tabActs>

// k null: not tied to a chat (agent login), shown in every workspace; ws: shown in that workspace only (a view's).
// title/note as t() arguments, rendered with the current language
type Msg = Parameters<typeof t>

// retry: offered next to the exit note (a failed login or install). preview: a file's tab that the next file without a
// tab takes (openFile); a double click pins it.
type TabBase = {
  k: Key | null
  ws?: Key | null
  host: string
  title: Msg
  note?: Msg
  preview?: boolean
  relay?: boolean // a terminal's
  onExit?: (code: number) => void
  retry?: () => void
}
// A tab has exactly one body: a terminal's command, a view's page, a file, a PR or All changes.
type Bodies = {
  argv: string[]
  view: ShownView
  file: TabFile
  pr: { project: ProjectId; number: number }
  changes: true
}
type TabBody = {
  [K in keyof Bodies]: Pick<Bodies, K> & { [O in Exclude<keyof Bodies, K>]?: never }
}[keyof Bodies]
type NewTab = TabBase & TabBody
export type TermTab = NewTab & { id: number }
