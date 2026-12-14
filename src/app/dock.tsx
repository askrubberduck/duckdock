/** @jsxImportSource react */
// The dock, for the selected workspace: Run (setup and teardown, then the run scripts), Ports and terminal tabs, each a
// tmux session in the workspace dir. On a desktop its tabs are panes of the workspace's tree (dock:<kind>, term:<n>),
// a group under the panel's by default (layout/main-area.tsx); a phone's pane shows it here (Dock).
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useSlowTick, useTick } from '../client/clock.ts'
import { DOCK_KINDS, dockPane } from '../client/layout.ts'
import { PROGRAM_ROLE, programWord, SCRIPT_ROLE, scriptPhase, scriptState } from '../client/look.ts'
import { macUrl } from '../client/loopback.ts'
import { portUrl, portWho } from '../client/ports.ts'
import { clearEnds, goneUntil, pickTerm, setDying, setGone, waitPort } from '../client/scope.ts'
import { readScripts, useScriptList } from '../client/scripts.ts'
import { ago, ANSI, key, timer, setupText, tail, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type {
  ProgramStatus,
  ScriptState,
  SetupState,
  Workspace,
  WorkspaceId,
  WorkspacePort,
  WorkspaceTerm,
} from '../protocol.ts'
import { isKind } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { links } from './markdown.tsx'
import { terminals } from './models.tsx'
import { linkVia } from './open-ask.tsx'
import { dockPanes, type DockKind, termPane } from './panes/registry.tsx'
import { isPhone } from './phone.tsx'
import { prefs } from './prefs.ts'
import { pressKeys } from './side.tsx'
import { copy } from './tauri.ts'
import { LogView } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Boundary, Empty, IconButton, SplitAction, Tab, Tabs } from './ui/ui.tsx'

type DockTab = DockKind | number // terms: a phone's list of them; number: a terminal's id
export interface DockWs {
  host: string
  id: WorkspaceId
  dir: string
}
export interface DockTerm extends DockWs {
  tid: number
  n: number // its number in the workspace, the session name's
  ended?: boolean // its program ended with an error: the tab stays to be read, the terminal is gone
  opened: boolean // shown here once: mounted and attached; another of the host's list is its tab alone
}

const DYING_MS = 5000
const GONE_MS = 10_000 // a terminal that ended here: a list read before that may still name it

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
// seen: a terminal's command done (term.tsx onSettle). ports: the workspace's count; its last one gone, the Ports tab
// goes back to Run, so a port listening again does not take the dock back to it.
// list: the workspace's terminals as its host has them (null: not read): those another client, or this one before its
// restart, started are tabs too. ask: a terminal whose program still runs, before it ends. reveal: a tab shown (its
// pane; '': a phone's Terms), after the render that has it.
export function useDock(
  client: WsClient,
  ws: DockWs | null,
  refresh: () => void,
  seen: () => void,
  ports: number,
  list: WorkspaceTerm[] | null,
  ask: (name: string, end: () => Promise<unknown>) => void,
  reveal: (pane: string) => void,
) {
  const [tab, setTab] = useState<DockTab>('run')
  const [asked, setAsked] = useState<{ x: DockTab } | null>(null)
  useEffect(() => void (!ports && setTab((v) => (v === 'ports' ? 'run' : v))), [ports])
  const [terms, setTerms] = useState<DockTerm[]>([])
  const next = useRef(1)
  const [again, setAgain] = useState(0) // the list is looked at again: a name it was stale for is not any more
  const stale = (k: string) => {
    setGone(k, Date.now() + GONE_MS)
    setTimeout(() => setAgain((n) => n + 1), GONE_MS + 100)
  }
  useEffect(() => clearEnds, [])
  const id = (x: DockWs & { n: number }) => `${key(x.host, x.id)}/${x.n}`
  useEffect(() => {
    if (!ws || !list) return
    const here = (x: DockTerm) => x.host === ws.host && x.id === ws.id
    const now = Date.now()
    const names = list.filter((l) => now >= goneUntil(id({ ...ws, n: l.n })))
    setTerms((ts) => {
      // an opened one that ended elsewhere says so itself: its attach exits
      const kept = ts.filter((x) => !here(x) || x.opened || names.some((l) => l.n === x.n))
      const add = names.filter((l) => !kept.some((x) => here(x) && x.n === l.n))
      if (!add.length && kept.length === ts.length) return ts
      return [...kept, ...add.map((l) => ({ ...ws, tid: next.current++, n: l.n, opened: false }))]
    })
  }, [list, ws && key(ws.host, ws.id), again])
  const rowOf = (x: DockTerm) => list?.find((y) => y.workspace === x.id && y.n === x.n)
  const nameOf = (x: DockTerm) => {
    const l = rowOf(x)
    if (!l) return t('tab.shell', { id: x.n })
    return list!.filter((y) => y.name === l.name).length > 1 ? `${l.name} ${l.n}` : l.name
  }
  // mounted from now on (a host's terminal: attached)
  const mount = (tid: number) =>
    setTerms((ts) => ts.map((y) => (y.tid === tid && !y.opened ? { ...y, opened: true } : y)))
  const show = (x: DockTab) => {
    if (typeof x === 'number') mount(x)
    setTab(x)
    setAsked({ x })
  }
  useEffect(() => {
    const x = asked?.x
    if (x === undefined) return
    const n = typeof x === 'number' ? terms.find((y) => y.tid === x)?.n : undefined
    reveal(typeof x !== 'number' ? (x === 'terms' ? '' : dockPane(x)) : n === undefined ? '' : `term:${n}`)
  }, [asked])
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notifyError(e))
  const mine = terms.filter((x) => ws && key(x.host, x.id) === key(ws.host, ws.id))
  const may = terminals()
  return {
    tab: typeof tab === 'number' && !mine.some((x) => x.tid === tab) ? 'run' : tab, // another workspace's terminal
    mine,
    terms,
    // the workspace's dock tabs as panes (layout.ts), which its tree places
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
            ...[
              ...mine.map((x) => x.n),
              ...list.filter((l) => Date.now() >= goneUntil(id({ ...ws, n: l.n }))).map((l) => l.n),
            ].map((n) => `term:${n}`),
          ]
        : null,
    show,
    mount,
    seen,
    // Its number is free on the host, whoever started the others: tmux would attach to a taken one.
    async add(at = ws) {
      if (!at) return
      const r = await client.call(at.host, 'host.terms', {}).catch((e) => void notifyError(e))
      if (!r) return
      const there = new Set(r.terms.filter((x) => x.workspace === at.id).map((x) => x.n))
      const tid = next.current++
      setTerms((ts) => {
        const used = new Set(ts.filter((x) => x.host === at.host && x.id === at.id).map((x) => x.n))
        const n = pickTerm(at.host, at.id, (n) => used.has(n) || there.has(n))
        setGone(id({ ...at, n }), null)
        return [...ts, { ...at, tid, n, opened: true }]
      })
      show(tid)
    },
    // its terminal ended with an error
    end: (x: DockTerm) => {
      setDying(id(x), Date.now() + DYING_MS)
      setTerms((ts) => ts.map((y) => (y.tid === x.tid ? { ...y, ended: true } : y)))
    },
    nameOf,
    rowOf,
    // exited: the shell ended its tmux session; else closing the tab ends the terminal, for every client
    close(x: DockTerm, exited = false) {
      const drop = () => {
        setTerms((ts) => ts.filter((y) => y.tid !== x.tid))
        setTab((v) => (v === x.tid ? (isPhone() ? 'terms' : 'run') : v))
      }
      if (x.ended) return (setAgain((n) => n + 1), drop()) // its number may be another terminal's by now
      if (exited) {
        stale(id(x))
        setDying(id(x), Date.now() + DYING_MS)
        return drop()
      }
      if (goneUntil(id(x)) === Infinity) return // ending
      const end = (force: boolean): Promise<unknown> => {
        setGone(id(x), Infinity)
        return client.call(x.host, 'term.kill', { workspace: x.id, n: x.n, ...(force && { force }) }).then(
          () => (stale(id(x)), drop()),
          (e) => {
            setGone(id(x), null)
            if (isKind(e, 'busy')) return ask(nameOf(x), () => end(true))
            notifyError(e)
            if (isKind(e, 'disconnected')) drop() // the host is away: the tab goes here, and comes back with its list
          },
        )
      }
      void end(false)
    },
    run: (name: string) =>
      ws
      && (show('run'),
      void waitPort(ws.host, ws.id, name),
      act(client.call(ws.host, 'script.run', { workspace: ws.id, name }))),
    stop: (names: string[]) =>
      ws
      && (show('run'),
      act(Promise.all(names.map((name) => client.call(ws.host, 'script.stop', { workspace: ws.id, name }))))),
  }
}
export type Docked = ReturnType<typeof useDock>

// A workspace's run scripts (the header's Run button, the running strip): on picking it, on tick (a run, stop or exit
// here) and as hostd's count of running ones changes (one started from another client). An untrusted file etc.: none.
export function useScripts(
  client: Pick<Client, 'call'>,
  ws: { host: string; id: WorkspaceId; running?: number } | null,
  tick: number,
) {
  const k = ws && key(ws.host, ws.id)
  useEffect(() => {
    if (ws) void readScripts(client.call, ws.host, ws.id).catch(() => {})
  }, [k, tick, ws?.running])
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
  min?: boolean // folded to its tab row (the tree's dock group: use-panes.ts dockFolded)
  fold?: (on: boolean) => void // folded (on) or opened: its fold button, a tab picked
}

// A phone's dock, under the panel in the column's pane: Run, Ports and its terminals as a list, one over the whole
// pane. Hidden without a workspace: the terminals in it stay mounted. It folds down to its tab row (a tab unfolds it).
export function Dock({ client, d, host, ws, ports = [], tick, min = false, fold }: DockProps) {
  const open = !!ws
  const may = terminals()
  const p = dockPanes({ client, d, host, ws, ports, tick, phone: true, may })
  // back to Run: its last port gone, a terminal no longer allowed here
  const tab = (typeof d.tab === 'number' ? may : p[d.tab].listed) ? d.tab : 'run'
  return (
    <div
      className={`dock${min ? ' min' : ''}`}
      style={{ display: open ? 'flex' : 'none' }}
    >
      <div className="bar">
        <IconButton
          icon="chevronDown"
          className="fold"
          label={t(min ? 'pane.unfold' : 'pane.fold')}
          onClick={() => fold?.(!min)}
        />
        <Tabs>
          {DOCK_ORDER.filter((k) => p[k].listed).map((k) => (
            <Tab
              key={k}
              on={tab === k}
              onClick={() => (d.show(k), min && fold?.(false))}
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
        const on = open && !min && tab === x.tid && d.mine.includes(x)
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

// A script's dot: its phase's role, pulsing while it runs.
const dotOf = (p?: SetupState['state']) => (p ? `${SCRIPT_ROLE[p]}${p === 'running' ? ' pulse' : ''}` : '')
// The last non-empty line of a log, as plain text.
const lastLine = (s = '') => ((s = s.replace(ANSI, '').trimEnd()), s.slice(s.lastIndexOf('\n') + 1).trim())

// Rows expanded this session, by host/workspace/script; collapsed by default.
const opened = new Set<string>()
type RowProps = {
  id: string
  name: string
  dot: string
  state: string
  host: string
  changed: () => void
  note?: ReactNode
  time?: ReactNode
  log?: string
  command?: string
  actions?: ReactNode
  said?: ProgramStatus // its own word on its state (Workspace.scriptStatus)
}
// One script (main.html .run-row): a dot while it runs, its name bold and its ports; under them its state, time and last
// output line; its action at the end. A click shows its command and log.
export function ScriptRow({ id, name, dot, state, host, changed, note, time, log, command, actions, said }: RowProps) {
  const open = opened.has(id)
  const toggle = () => (open ? opened.delete(id) : opened.add(id), changed())
  const last = lastLine(log)
  return (
    <>
      <div
        className="line-row inset"
        onClick={toggle}
        {...pressKeys(toggle)}
        aria-expanded={open}
        title={t('script.details')}
      >
        <div className="grow">
          <div className="hrow">
            {dot && (
              <span
                className={`dot ${dot}`}
                role="img"
                title={state}
                aria-label={state}
              />
            )}
            <b className="trunc">{name}</b>
            {note}
          </div>
          <div className="meta hrow run-state">
            <span className={dot === SCRIPT_ROLE.failed ? 'err' : undefined}>{state}</span>
            {time && <span>{time}</span>}
            <Said s={said} />
            {last && (
              <span
                className="trunc"
                title={last}
              >
                {last}
              </span>
            )}
          </div>
        </div>
        {actions && (
          <span
            className="hrow gap-1 flex-none"
            onClick={(e) => e.stopPropagation()}
          >
            {actions}
          </span>
        )}
      </div>
      {open && (
        <div className="script-out">
          {command && (
            <div className="hrow gap-1">
              <code
                className="mono muted grow trunc"
                title={command}
              >
                {command}
              </code>
              <IconButton
                icon="copy"
                label={t('script.copyCmd')}
                onClick={() => copy(command)}
              />
            </div>
          )}
          {/* its URLs open as a chat's do (markdown.tsx), a remote dev server's through its host */}
          {log ? (
            <LogView
              text={log}
              onLink={(url) => links.host(url, host)}
            />
          ) : (
            <div className="muted">{t('panel.noOutput')}</div>
          )}
        </div>
      )}
    </>
  )
}

// The notification for a run script that ended after 10 s or more, as enabled in app prefs; none for setup, teardown
// or a stopped one (code null).
export function scriptDone(
  u: { name: string; code: number | null; startedAt?: number; endedAt?: number },
  title: string,
) {
  if (
    !prefs().notify.script
    || u.code === null
    || u.name === 'setup'
    || u.name === 'teardown'
    || u.startedAt === undefined
    || u.endedAt === undefined
    || u.endedAt - u.startedAt < 10_000
  )
    return null
  return u.code === 0 ? t('script.done', { title }) : t('script.doneFailed', { title, code: u.code })
}

// A program's own word on its state (OSC 7501) in its role's colour, a script's or a terminal's; idle says nothing.
function Said({ s, lead = '' }: { s?: ProgramStatus; lead?: string }) {
  const word = programWord(s)
  return s && word ? <span className={PROGRAM_ROLE[s.state]}>{lead + word}</span> : null
}

// The end of a listed terminal's line: its program runs, else its last output; then its program's own word.
export function TermState({ row }: { row?: WorkspaceTerm }) {
  useTick(!!row && !row.busy, true)
  if (!row) return undefined
  return (
    <>
      {` · ${row.busy ? t('dock.busy') : t('dock.ago', { ago: ago(Date.now() - row.at) })}`}
      <Said
        s={row.status}
        lead=" · "
      />
    </>
  )
}

// A run script's row: its title, status, and time (running: for how long; ended: how long ago, and how long it ran).
export const runRow = (s: ScriptState, now: number, said?: ProgramStatus) => ({
  said,
  name: s.title ?? s.name,
  command: s.command,
  dot: dotOf(scriptPhase(s)),
  state: scriptState(s),
  time:
    s.startedAt === undefined ? undefined : s.running ? (
      <Elapsed from={s.startedAt} />
    ) : s.endedAt === undefined ? undefined : (
      t('script.ago', { ago: ago(now - s.endedAt), took: timer(s.endedAt - s.startedAt) })
    ),
})

// Two groups: setup and teardown, then the run scripts. The log fetched via script.log replaces what
// streamed in before it: one socket keeps order, so later chunks arrive after the reply and append.
export function Scripts({
  client,
  host,
  ws,
  ports,
  tick,
  run,
  stop,
}: {
  client: Client & Pick<WsClient, 'forwardPort'>
  host: string
  ws: Workspace
  ports: WorkspacePort[]
  tick: number
  run: (name: string) => void
  stop: (names: string[]) => void
}) {
  const read = useScriptList(host, ws.id),
    list = read?.v ?? null,
    err = read?.err ?? ''
  const [logs, setLogs] = useState<Record<string, string>>({})
  const [, bump] = useState(0)
  useEffect(() => {
    setLogs({})
    return client.on((u) => {
      if (u.type === 'script' && u.host === host && u.workspace === ws.id)
        setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? '') + u.chunk) }))
    })
  }, [host, ws.id])
  useEffect(() => {
    void readScripts(client.call, host, ws.id).catch(() => {})
  }, [host, ws.id, tick, ws.running]) // running: a script another client started
  const names = list ? ['setup', ...list.map((r) => r.name)] : []
  useEffect(() => {
    let live = true
    for (const name of names) {
      client.call(host, 'script.log', { workspace: ws.id, name }).then(
        (r) => live && setLogs((l) => ({ ...l, [name]: tail(r.text) })),
        () => {},
      )
    }
    return () => void (live = false)
  }, [host, ws.id, tick, names.join('\0')])
  useSlowTick()
  const now = Date.now()
  const row = (name: string) => ({
    id: `${host}/${ws.id}/${name}`,
    host,
    changed: () => bump((n) => n + 1),
    log: logs[name],
  })

  // Measure only the initial rows. Opening logs or streaming output must not move the splitter.
  const scripts = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = scripts.current
    const pane = el?.closest<HTMLElement>('.dock-kid')
    if (!el || !pane) return
    const rows = el.querySelectorAll<HTMLElement>(':scope > .line-row, :scope > .section-label')
    const height = Array.from(rows).reduce((sum, row) => sum + row.getBoundingClientRect().height, 0)
    pane.style.setProperty('--run-rows', height + 'px')
    return () => {
      pane.style.removeProperty('--run-rows')
    }
  }, [host, ws.id, list?.length, err])
  if (err) return <div className="pad err">{err}</div>
  if (!list) return <Empty>{t('common.loading')}</Empty>
  // setup and teardown first, as the run scripts' rows; teardown runs only as the workspace goes, so it has no action
  const setup = ws.setup
  return (
    <div
      className="scripts"
      ref={scripts}
    >
      <h4 className="section-label">{t('dock.setup')}</h4>
      <ScriptRow
        {...row('setup')}
        {...runRow(
          {
            name: 'setup',
            command: '',
            default: false,
            running: setup?.state === 'running',
            code: setup && setup.state !== 'running' ? (setup.code ?? (setup.state === 'ok' ? 0 : null)) : undefined,
          },
          now,
        )}
        // a setup that failed to start or that a hostd restart cut has no code: failed all the same
        {...(setup?.state === 'failed' && setup.code == null && { dot: dotOf('failed'), state: setupText(setup) })}
        actions={
          <RunStop
            running={setup?.state === 'running'}
            run={() => run('setup')}
            stop={() => stop(['setup'])}
          />
        }
      />
      <ScriptRow
        {...row('teardown')}
        {...runRow({ name: 'teardown', command: '', default: false, running: false }, now)}
        note={<span className="muted trunc">{t('panel.teardownNote')}</span>}
      />
      <h4 className="section-label">{t('dock.scripts')}</h4>
      {!list.length && <Empty>{t('panel.noRun')}</Empty>}
      {list.map((s) => (
        <ScriptRow
          key={s.name}
          {...row(s.name)}
          {...runRow(s, now, ws.scriptStatus?.[s.name])}
          note={
            <>
              {s.default && <span className="muted">{t('common.default')}</span>}
              {s.running
                && ports
                  .filter((p) => p.script === s.name)
                  .map((p) => (
                    <span
                      key={p.port}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <SplitAction
                        title={t('ports.copy')}
                        onClick={() => copyPort(client, host, p)}
                        extTitle={t('ports.open')}
                        onExternal={() => links.host(portUrl(p), host)}
                      >
                        :{p.port}
                      </SplitAction>
                    </span>
                  ))}
            </>
          }
          actions={<RunStop {...{ running: s.running, run: () => run(s.name), stop: () => stop([s.name]) }} />}
        />
      ))}
    </div>
  )
}

// A script's action (main.html .run-row): Run, or while it runs restart and Stop.
const RunStop = ({ running, run, stop }: { running: boolean; run: () => void; stop: () => void }) =>
  running ? (
    <>
      <IconButton
        icon="refresh"
        label={t('panel.restart')}
        onClick={run}
      />
      <IconButton
        icon="stop"
        label={t('panel.stop')}
        onClick={stop}
      />
    </>
  ) : (
    <IconButton
      icon="play"
      label={t('panel.run')}
      onClick={run}
    />
  )

// A port's URL to copy: on a remote host, the forwarded one (client/loopback.ts).
const copyPort = (client: Pick<WsClient, 'forwardPort'>, host: string, p: WorkspacePort) =>
  void copy(macUrl(portUrl(p), linkVia(host), (h, x, v6) => client.forwardPort(h, x, v6)))

// The Ports tab: each port a row, as a script's (terminal-like): the port, its process and who started it, copy and
// open. On a remote host, open forwards it (client/loopback.ts).
export function Ports({ client, host, ports }: { client: WsClient; host: string; ports: WorkspacePort[] }) {
  return (
    <div className="scripts">
      {ports.map((p) => (
        <div
          key={p.port}
          className="line-row inset"
        >
          <span className="hstack gap-2">
            <SplitAction
              title={t('ports.copy')}
              onClick={() => copyPort(client, host, p)}
              extTitle={t('ports.open')}
              onExternal={() => links.host(portUrl(p), host)}
            >
              :{p.port}
            </SplitAction>
            <span className="muted trunc">
              {p.name} · {portWho(p)} · {t('ports.pid', { pid: p.pid })}
            </span>
          </span>
        </div>
      ))}
      {host !== 'local' && <div className="muted pad">{t('ports.viaHost', { host })}</div>}
    </div>
  )
}

export const scriptTitle = (s: ScriptState) => s.title ?? s.name
