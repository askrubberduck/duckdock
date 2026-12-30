// App's tabs in the main area: open and close, an event's pager and a workspace's file. A host's tool
// flows (tools.ts) open theirs through openTab.
import type { RefObject, Dispatch, SetStateAction } from 'react'

import { artName } from '../../client/artifacts.ts'
import { pagerCmd } from '../../client/chat/steps.ts'
import { key, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { ProjectId, WorkspaceId } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import type { WsClient } from '../app-types.ts'
import type { TabFile } from '../files/file-view.tsx'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import type { LeaveScreen, SetScreen } from '../overlay.ts'
import type { ScreenAsk } from '../screen/screen.tsx'

// What tabActs reads from App.
type TabDeps = Pick<WorkspaceState, 'cur'> & {
  nextTab: RefObject<number>
  setView: Dispatch<SetStateAction<string>>
  setTabs: Dispatch<SetStateAction<TermTab[]>>
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  client: WsClient
  call: WsClient['call']
  tabsRef: RefObject<TermTab[]>
}

export function tabActs(deps: TabDeps) {
  // show: it takes the view (else it waits in its group: a tab restored with its workspace's layout); a host's command
  // its own page
  function openTab(t: NewTab, show = true) {
    const id = deps.nextTab.current++
    deps.setTabs((ts) => [...ts, { ...t, id }])
    if (isHostTab(t)) deps.setScreen({ k: 'term', pane: `t${id}` })
    else if (show) deps.setView(`t${id}`)
    return id
  }
  // The tab that is already open, else a new one.
  const showTab = (had: TermTab | undefined, t: NewTab) => void (had ? deps.setView(`t${had.id}`) : openTab(t))
  // A workspace's file or artifact (files/file-view.tsx) in its workspace's row; opened again: its tab, with what the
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
  // A PR of the workspace's project (pr/page.tsx) in its workspace's one PR tab: another PR takes that tab.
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
  // A workspace's one screen (screen/screen.tsx); url: the page it goes to, else it shows the one it has.
  function openScreen(host: string, ws: WorkspaceId, url?: string) {
    const k = key(host, ws),
      had = deps.tabsRef.current.find((x) => x.ws === k && x.screen)
    if (had && url) deps.setTabs((ts) => ts.map((x) => (x.id === had.id && x.screen ? { ...x, screen: { url } } : x)))
    showTab(had, { k: null, ws: k, host, title: ['tab.screen'], screen: { url } })
  }
  // A shown file's tab gives the view to its workspace's next open file (else the one before), not to the chat. ids:
  // all at once (the bar's Files ×), as tabsRef lags a render behind.
  function closeTab(...ids: number[]) {
    const tabs = deps.tabsRef.current,
      gone = (t: TermTab) => ids.includes(t.id),
      x = tabs.find(gone),
      files = x?.file ? tabs.filter((t) => t.file && t.ws === x.ws) : []
    deps.setTabs((ts) => ts.filter((t) => !gone(t)))
    deps.leaveScreen((s) => s.k === 'term' && ids.some((id) => s.pane === `t${id}`))
    // functional: login's onExit holds an old closure
    deps.setView((v) => {
      if (!tabs.some((t) => gone(t) && `t${t.id}` === v)) return v
      const i = files.findIndex((t) => `t${t.id}` === v),
        next = i < 0 ? undefined : [...files.slice(i + 1), ...files.slice(0, i).reverse()].find((t) => !gone(t))
      return next ? `t${next.id}` : 'chat'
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
  // A tab of a workspace's stored layout (stableOf) opened again, not shown; null: it names nothing that opens.
  function restoreTab(host: string, ws: WorkspaceId, pane: string) {
    const k = key(host, ws),
      i = pane.indexOf(':'),
      kind = pane.slice(0, i),
      rest = pane.slice(i + 1)
    if (pane === 'changes') return openTab({ k: null, ws: k, host, title: ['diff.allChanges'], changes: true }, false)
    if (pane === 'screen') return openTab({ k: null, ws: k, host, title: ['tab.screen'], screen: {} }, false)
    if (kind === 'file')
      return openTab({ k: null, ws: k, host, title: ['tab.file', { name: rest }], file: { path: rest } }, false)
    if (kind === 'pr') {
      const i = rest.lastIndexOf(':'),
        number = Number(rest.slice(i + 1))
      if (i < 0 || !Number.isInteger(number)) return null
      return openTab(
        {
          k: null,
          ws: k,
          host,
          title: ['tab.pr', { n: number }],
          pr: { project: asProjectId(rest.slice(0, i)), number },
        },
        false,
      )
    }
    return null
  }
  const patchTab = (id: number, p: Partial<TabBase>) =>
    deps.setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  return {
    openTab,
    restoreTab,
    closeTab,
    openFile,
    pinTab,
    openPr,
    openChanges,
    openScreen,
    openEvent,
    patchTab,
  }
}
export type TabActs = ReturnType<typeof tabActs>

// A tab by what it shows, for its workspace's stored layout (hooks/use-panes.ts); null: it lives this session only (a
// command's terminal, an artifact's file with its chat).
export function stableOf(x: TermTab) {
  if (x.changes) return 'changes'
  if (x.screen) return 'screen'
  if (x.file) return x.file.art ? null : `file:${x.file.path}`
  if (x.pr) return `pr:${x.pr.project}:${x.pr.number}`
  return null
}
// A host's command (an agent's login, an install): of no chat and no workspace, so the sidebar's Terminals has it.
export const isHostTab = (x: NewTab) => !!x.argv && !x.k && !x.ws

// k null: not tied to a chat, a host's (isHostTab) or its workspace's; ws: shown in that workspace only.
// title as t() arguments, rendered with the current language
type Msg = Parameters<typeof t>

// retry: offered next to the exit note (a failed login or install). preview: a file's tab that the next file without a
// tab takes (openFile); a double click pins it.
type TabBase = {
  k: Key | null
  ws?: Key | null
  host: string
  title: Msg
  code?: number // a command's, once it ended
  preview?: boolean
  relay?: boolean // a terminal's
  onExit?: (code: number) => void
  retry?: () => void
}
// A tab has exactly one body: a terminal's command, a file, a PR, the screen or All changes.
type Bodies = {
  argv: string[]
  file: TabFile
  pr: { project: ProjectId; number: number }
  changes: true
  screen: ScreenAsk
}
type TabBody = {
  [K in keyof Bodies]: Pick<Bodies, K> & { [O in Exclude<keyof Bodies, K>]?: never }
}[keyof Bodies]
type NewTab = TabBase & TabBody
export type TermTab = NewTab & { id: number }
