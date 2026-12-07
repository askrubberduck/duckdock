// App's tabs in the main area: open and close, the agent's native TUI, an event's pager, a view's page and a
// workspace's file. A host's tool flows (tools.ts) open theirs through openTab.
import type { RefObject, Dispatch, SetStateAction } from 'react'

import { artName } from '../../client/artifacts.ts'
import { nativeArgv, nativeEnded } from '../../client/native.ts'
import { pagerCmd } from '../../client/steps.ts'
import { key, notify, type Key, run } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import type { ProjectId, WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import type { TabFile } from '../file-view.tsx'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { viewKey, type ShownView } from '../view.tsx'

// What tabActs reads from App.
type TabDeps = Pick<WorkspaceState, 'cur'> & {
  nextTab: RefObject<number>
  setView: Dispatch<SetStateAction<string>>
  setTabs: Dispatch<SetStateAction<TermTab[]>>
  client: WsClient
  call: WsClient['call']
  tabsRef: RefObject<TermTab[]>
}

export function tabActs(deps: TabDeps) {
  // show: it takes the view (else it waits in its group: a tab restored with its workspace's layout)
  function openTab(t: NewTab, show = true) {
    const id = deps.nextTab.current++
    deps.setTabs((ts) => [...ts, { ...t, id }])
    if (show) deps.setView(`t${id}`)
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
  // The agent's native TUI (client/native.ts); closing the tab leaves it running.
  async function native(r = deps.cur) {
    if (!r) return
    const {
      host: { name: host },
      session: s,
      key: k,
    } = r
    const id = openTab({
      k,
      host,
      title: ['tab.native', { id: s.id }],
      argv: await nativeArgv(deps.call, host, s),
      onExit: (exited) =>
        run(
          nativeEnded(deps.call, host, s.id, exited).then((gone) => {
            patchTab(id, { note: [gone ? 'tab.nativeExited' : 'tab.nativeDetached'] })
            if (!gone) notify(t('toast.nativeDetached', { id: s.id }))
          }),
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
  // A tab of a workspace's stored layout (stableOf) opened again, not shown; null: it names nothing that opens.
  function restoreTab(host: string, ws: WorkspaceId, pane: string) {
    const k = key(host, ws),
      i = pane.indexOf(':'),
      kind = pane.slice(0, i),
      rest = pane.slice(i + 1)
    if (pane === 'changes') return openTab({ k: null, ws: k, host, title: ['diff.allChanges'], changes: true }, false)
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
    if (kind === 'view') {
      const v = viewOf(rest)
      return v && openTab({ k: null, ws: k, host, title: ['view.cmd', { name: v.name }], view: v }, false)
    }
    return null
  }
  const patchTab = (id: number, p: Partial<TabBase>) =>
    deps.setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  return {
    openTab,
    restoreTab,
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

// A tab by what it shows, for its workspace's stored layout (hooks/use-panes.ts); null: it lives this session only (a
// command's terminal, an artifact's file with its chat).
export function stableOf(x: TermTab) {
  if (x.changes) return 'changes'
  if (x.file) return x.file.art ? null : `file:${x.file.path}`
  if (x.pr) return `pr:${x.pr.project}:${x.pr.number}`
  if (x.view) return `view:${JSON.stringify(x.view)}`
  return null
}
// A stored view's tab (the app's own storage): each field checked.
const isStr = (x: unknown): x is string => typeof x === 'string'
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null
const isAt = (x: unknown): x is ShownView['at'] =>
  isObj(x) && (isStr(x.workspace) || (isStr(x.project) && isStr(x.key)))
const isView = (v: unknown): v is ShownView =>
  isObj(v) && isStr(v.host) && isStr(v.name) && isStr(v.target) && isAt(v.at) && (v.ws === null || isStr(v.ws))
function viewOf(s: string): ShownView | null {
  try {
    const v: unknown = JSON.parse(s)
    if (isView(v)) return v
  } catch {}
  return null
}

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
