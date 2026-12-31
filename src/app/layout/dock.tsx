/** @jsxImportSource react */
// The dock, for the selected workspace: Run (setup and teardown, then the run scripts), Ports and terminal tabs, each a
// tmux session in the workspace dir. On a desktop its tabs are panes of the workspace's tree (dock:<kind>, term:<n>),
// a group under the panel's by default (layout/main-area.tsx); a phone's pane shows it here (Dock).
import { Fragment, useEffect, useState } from 'react'

import { DOCK_KINDS, dockPane } from '../../client/layout.ts'
import { notify } from '../../client/notices.ts'
import { readScripts, useScriptList, useStarts } from '../../client/ports/scripts.ts'
import { waitPort } from '../../client/scope.ts'
import type { Spot } from '../../client/spaces.ts'
import { key } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { ScriptState, Workspace, WorkspaceId, WorkspacePort, HostTerm } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { useTermList } from '../hooks/use-term-list.ts'
import { dockPanes, type DockKind, termPane } from '../panes/registry.tsx'
import { isPhone } from '../phone/phone.tsx'
import { terminals } from '../shared-prefs.ts'
import { Boundary, IconButton, Tab, Tabs } from '../ui/ui.tsx'

type DockTab = DockKind | number // terms: a phone's list of them; number: a terminal's id
export interface DockWs {
  host: string
  id: WorkspaceId
  dir: string
}

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
// seen: a terminal's command done (term/term.tsx onSettle). ports: the workspace's count; its last one gone, the Ports tab
// goes back to Run, so a port listening again does not take the dock back to it.
// list, ask: useTermList's. reveal: a tab shown (its pane; '': a phone's Terms), after the render that has it; beside:
// where it goes: a group of its own on a side of another tab's, or among its tabs.
export function useDock(
  client: WsClient,
  ws: DockWs | null,
  refresh: () => void,
  seen: () => void,
  ports: number,
  list: HostTerm[] | null,
  ask: (name: string, end: () => Promise<unknown>) => void,
  reveal: (pane: string, beside?: Spot) => void,
  runs: Workspace | undefined, // whose scripts Run shows: the workspace, or a task's picked repository
) {
  const [tab, setTab] = useState<DockTab>('run')
  const [asked, setAsked] = useState<{ x: DockTab; beside?: Spot } | null>(null)
  useEffect(() => void (!ports && setTab((v) => (v === 'ports' ? 'run' : v))), [ports])
  const terminalsOf = useTermList(client, ws, list, ask, (tid) =>
    setTab((v) => (v === tid ? (isPhone() ? 'terms' : 'run') : v)),
  )
  const { terms, mine, mount } = terminalsOf
  // asks: the dock itself is asked for, so its pane comes into view
  const show = (x: DockTab, asks = true, beside?: Spot) => {
    if (typeof x === 'number') mount(x)
    setTab(x)
    if (asks) setAsked({ x, beside })
  }
  useEffect(() => {
    const x = asked?.x
    if (x === undefined) return
    const n = typeof x === 'number' ? terms.find((y) => y.tid === x)?.n : undefined
    reveal(
      typeof x !== 'number' ? (x === 'terms' ? '' : dockPane(x)) : n === undefined ? '' : `term:${n}`,
      asked?.beside,
    )
  }, [asked])
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notify(e))
  const may = terminals()
  return {
    tab: typeof tab === 'number' && !mine.some((x) => x.tid === tab) ? 'run' : tab, // another workspace's terminal
    mine,
    terms,
    // the workspace's dock tabs as panes (layout.ts), which its tree places
    runs,
    tabs: ws
      ? [
          ...DOCK_KINDS.filter((k) => k !== 'ports' || ports).map(dockPane),
          ...(may ? mine.map((x) => `term:${x.n}`) : []),
        ]
      : [],
    // the panes the workspace still has: Run and Ports always (a tab not listed now hides, its place kept), its
    // terminals' its host's list (less ones ended here) and its own, whether this client may show them now or not;
    // null: not listed yet. From the list itself: terms takes the list in an effect, a render later.
    live:
      ws && list
        ? [
            ...DOCK_KINDS.map(dockPane),
            ...[...mine.map((x) => x.n), ...terminalsOf.listed().map((l) => l.n)].map((n) => `term:${n}`),
          ]
        : null,
    show,
    mount,
    seen,
    async add(beside?: Spot) {
      const tid = ws && (await terminalsOf.add(ws))
      if (tid) show(tid, true, beside)
    },
    take: (at: DockWs, n: number, beside?: Spot) => show(terminalsOf.take(at, n), true, beside),
    end: terminalsOf.end,
    restart: terminalsOf.restart,
    rename: terminalsOf.rename,
    nameOf: terminalsOf.nameOf,
    rowOf: terminalsOf.rowOf,
    close: terminalsOf.close,
    run: (name: string) =>
      ws
      && runs
      && (show('run'),
      void waitPort(ws.host, runs.id, name),
      act(client.call(ws.host, 'script.run', { workspace: runs.id, name }))),
    stop: (names: string[]) =>
      ws
      && runs
      && (show('run'),
      act(Promise.all(names.map((name) => client.call(ws.host, 'script.stop', { workspace: runs.id, name }))))),
  }
}
export type Docked = ReturnType<typeof useDock>

// A workspace's run scripts (the header's Run button, the running strip): on picking it, on tick (a run, stop or exit
// here) and as hostd's count of running ones grows (one started from another client). An untrusted file etc.: none.
export function useScripts(
  client: Pick<Client, 'call'>,
  ws: { host: string; id: WorkspaceId; running?: number } | null,
  tick: number,
) {
  const k = ws && key(ws.host, ws.id),
    starts = useStarts(k ?? '', ws?.running)
  useEffect(() => {
    if (ws) void readScripts(client.call, ws.host, ws.id).catch(() => {})
  }, [k, tick, starts])
  return useScriptList(ws?.host, ws?.id)?.v ?? NO_SCRIPTS
}
const NO_SCRIPTS: ScriptState[] = []

// ports: the workspace's listening ports (hostd host.ports)
type DockProps = {
  client: WsClient
  d: Docked
  host?: string
  ws?: Workspace
  ports?: WorkspacePort[]
  tick: number
}

// A phone's dock, in the panel's place in the column's pane: Scripts, Ports and its terminals as a list, one over the
// whole pane. Hidden without a workspace: the terminals in it stay mounted.
export function Dock({ client, d, host, ws, ports = [], tick }: DockProps) {
  const open = !!ws
  const may = terminals()
  const p = dockPanes({ client, d, host, ws, ports, tick, phone: true, may })
  // back to Run: its last port gone, a terminal no longer allowed here
  const tab = (typeof d.tab === 'number' ? may : p[d.tab].listed) ? d.tab : 'run'
  return (
    <div
      className="dock"
      style={{ display: open ? 'flex' : 'none' }}
    >
      <div className="bar">
        <Tabs>
          {DOCK_ORDER.filter((k) => p[k].listed).map((k) => (
            <Tab
              key={k}
              on={tab === k}
              onClick={() => d.show(k)}
            >
              {p[k].title}
            </Tab>
          ))}
          {may && (
            <IconButton
              icon="plus"
              label={t('dock.newTerm')}
              onClick={() => void d.add()}
            />
          )}
        </Tabs>
      </div>
      {typeof tab !== 'number' && <Fragment key={tab}>{p[tab].render()}</Fragment>}
      {(may ? d.terms : []).flatMap((x) => {
        if (!x.opened) return []
        const on = open && tab === x.tid && d.mine.includes(x)
        return (
          <Boundary
            key={x.tid}
            close={() => d.close(x)}
            hidden={!on}
          >
            {termPane(x, on, { client, d }).render()}
          </Boundary>
        )
      })}
    </div>
  )
}
const DOCK_ORDER: DockKind[] = ['run', 'ports', 'terms']
