/** @jsxImportSource react */
// The dock at the bottom of the right column, for the selected workspace: Run (setup and teardown, then the run
// scripts) and terminal tabs, each a tmux session in the workspace dir. Its height and shown state are prefs
// (⌘J toggles).
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { useTick } from '../client/clock.ts'
import { SCRIPT_ROLE, scriptPhase, scriptState } from '../client/look.ts'
import { macUrl } from '../client/loopback.ts'
import { portUrl, portWho } from '../client/ports.ts'
import { waitPort } from '../client/scope.ts'
import { readScripts, useScriptList } from '../client/scripts.ts'
import { ago, ANSI, key, timer, setupText, tail, notifyError, wsLabel } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import type { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import type { ScriptState, SetupState, Workspace, WorkspaceId, WorkspacePort, WorkspaceTerm } from '../protocol.ts'
import { isKind } from '../protocol.ts'
import { termName, tmuxNew } from '../tmux.ts'
import { links } from './markdown.tsx'
import { linkVia } from './modals.tsx'
import { terminals } from './models.tsx'
import { isPhone } from './phone.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { copy } from './tauri.ts'
import { LogView, Term } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Boundary, Empty, IconButton, Resizer, Tab, Tabs } from './ui/ui.tsx'

type WsClient = ReturnType<typeof createWsClient>
type DockTab = 'run' | 'ports' | 'terms' | number // terms: a phone's list of them; number: a terminal's id
export interface DockWs {
  host: string
  id: WorkspaceId
  dir: string
}
interface DockTerm extends DockWs {
  tid: number
  n: number // its number in the workspace, the session name's
  ended?: boolean // its program ended with an error: the tab stays to be read, the terminal is gone
  opened: boolean // shown here once: mounted and attached; another of the host's list is its tab alone
}

const tmuxName = (x: DockTerm) => termName(x.id, x.n)
const DYING_MS = 5000
const GONE_MS = 10_000 // a terminal that ended here: a list read before that may still name it

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
// seen: a terminal's command done (term.tsx onSettle). ports: the workspace's count; its last one gone, the Ports tab
// goes back to Run, so a port listening again does not take the dock back to it.
// list: the workspace's terminals as its host has them (null: not read): those another client, or this one before its
// restart, started are tabs too. ask: a terminal whose program still runs, before it ends.
export function useDock(
  client: WsClient,
  ws: DockWs | null,
  refresh: () => void,
  seen: () => void,
  ports = 0,
  list: WorkspaceTerm[] | null = null,
  ask: (name: string, end: () => Promise<unknown>) => void = (_, end) => void end(),
) {
  const [tab, setTab] = useState<DockTab>('run')
  useEffect(() => void (!ports && setTab((v) => (v === 'ports' ? 'run' : v))), [ports])
  const [terms, setTerms] = useState<DockTerm[]>([])
  const next = useRef(1)
  const gone = useRef(new Map<string, number>()) // ended here, till when its name in a list is stale; Infinity: ending
  const [again, setAgain] = useState(0) // the list is looked at again: a name it was stale for is not any more
  const stale = (k: string) => {
    gone.current.set(k, Date.now() + GONE_MS)
    setTimeout(() => setAgain((n) => n + 1), GONE_MS + 100)
  }
  const dying = useRef(new Map<string, number>()) // ended by itself: tmux keeps its session a moment (tmux.ts), its number is not free
  const id = (x: DockWs & { n: number }) => `${key(x.host, x.id)}/${x.n}`
  useEffect(() => {
    if (!ws || !list) return
    const here = (x: DockTerm) => x.host === ws.host && x.id === ws.id
    const now = Date.now()
    const names = list.filter((l) => now >= (gone.current.get(id({ ...ws, n: l.n })) ?? 0))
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
  const show = (x: DockTab) => {
    setPrefs({ sideOpen: true, dockMin: false })
    if (typeof x === 'number') setTerms((ts) => ts.map((y) => (y.tid === x && !y.opened ? { ...y, opened: true } : y)))
    setTab(x)
  }
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notifyError(e))
  const mine = terms.filter((x) => ws && key(x.host, x.id) === key(ws.host, ws.id))
  return {
    tab: typeof tab === 'number' && !mine.some((x) => x.tid === tab) ? 'run' : tab, // another workspace's terminal
    mine,
    terms,
    show,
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
        const taken = (k: string) => gone.current.get(k) === Infinity || Date.now() < (dying.current.get(k) ?? 0)
        let n = 1
        while (used.has(n) || there.has(n) || taken(id({ ...at, n }))) n++
        gone.current.delete(id({ ...at, n }))
        return [...ts, { ...at, tid, n, opened: true }]
      })
      show(tid)
    },
    // its terminal ended with an error
    end: (x: DockTerm) => {
      dying.current.set(id(x), Date.now() + DYING_MS)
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
        dying.current.set(id(x), Date.now() + DYING_MS)
        return drop()
      }
      if (gone.current.get(id(x)) === Infinity) return // ending
      const end = (force: boolean): Promise<unknown> => {
        gone.current.set(id(x), Infinity)
        return client.call(x.host, 'term.kill', { workspace: x.id, n: x.n, ...(force && { force }) }).then(
          () => (stale(id(x)), drop()),
          (e) => {
            gone.current.delete(id(x))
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

// acts: the bar's end (main.tsx: run); ports: the workspace's listening ports (hostd host.ports)
type DockProps = {
  client: WsClient
  d: Docked
  host?: string
  ws?: Workspace
  ports?: WorkspacePort[]
  tick: number
  acts?: ReactNode
  phone?: boolean // its terminals as a list, one at a time over the whole pane
}

// The right column: the panel (panel.tsx) over the dock, sharing one width, shown or hidden as one (prefs sideOpen);
// hidden, it stays mounted for the terminals.
// open: it shows (main.tsx rightOpen: sideOpen, unless a narrow window folds it; a tablet's drawer). head: a phone's pane of its own (main.tsx), this bar
// over it, shown whatever sideOpen and full width.
export function Side({
  panel,
  inert,
  open,
  head,
  ...dock
}: DockProps & { panel: ReactNode; inert?: boolean; open?: boolean; head?: ReactNode }) {
  const shown = !!dock.ws && (!!head || !!open)
  return (
    <aside
      className={`right${dock.phone && typeof dock.d.tab === 'number' && terminals() ? ' term-full' : ''}`}
      inert={inert}
      style={{ width: head ? undefined : prefs().panelWidth, display: shown ? 'flex' : 'none' }}
    >
      <Resizer
        edge="left"
        set={(w) => setPrefs({ panelWidth: w })}
        min={280}
        max={() => innerWidth * 0.6}
        label={t('panel.resize')}
      />
      {head}
      {panel}
      <Dock {...dock} />
    </aside>
  )
}

// Always rendered, hidden without a workspace or while closed: the terminals in it stay mounted.
// Under the panel it folds down to its tab row (an accordion; a tab unfolds it).
export function Dock({ client, d, host, ws, ports = [], tick, acts, phone }: DockProps) {
  const open = !!ws,
    min = !!prefs().dockMin
  const show = d.show
  const may = terminals()
  // back to Run: its last port gone, the list off a phone, a terminal no longer allowed here
  const tab =
    (d.tab === 'ports' && !ports.length)
    || (d.tab === 'terms' && !(phone && may))
    || (typeof d.tab === 'number' && !may)
      ? 'run'
      : d.tab
  return (
    <div
      className={`dock${min ? ' min' : ''}`}
      style={{ height: min ? undefined : prefs().dockHeight, display: open ? 'flex' : 'none' }}
    >
      <Resizer
        edge="top"
        set={(h) => setPrefs({ dockHeight: h })}
        min={120}
        max={() => innerHeight - 200}
        label={t('dock.resize')}
      />
      <div className="bar">
        <IconButton
          icon="chevronDown"
          className="fold"
          label={t(min ? 'dock.unfold' : 'dock.fold')}
          onClick={() => setPrefs({ dockMin: !min })}
        />
        <Tabs>
          <Tab
            on={tab === 'run'}
            onClick={() => show('run')}
          >
            {t('dock.run')}
          </Tab>
          {ports.length > 0 && (
            <Tab
              on={tab === 'ports'}
              onClick={() => show('ports')}
            >
              {t('dock.ports')} <span className="count">{ports.length}</span>
            </Tab>
          )}
          {phone && may && (
            <Tab
              on={tab === 'terms'}
              onClick={() => show('terms')}
            >
              {t('dock.terms')} {d.mine.length > 0 && <span className="count">{d.mine.length}</span>}
            </Tab>
          )}
          {(phone || !may ? [] : d.mine).map((x) => (
            <Tab
              key={x.tid}
              on={tab === x.tid}
              onClick={() => show(x.tid)}
              close={() => d.close(x)}
            >
              {d.nameOf(x)}
            </Tab>
          ))}
          {may && (
            <IconButton
              icon="plus"
              label={t('dock.newTerm')}
              onClick={() => (setPrefs({ dockMin: false }), void d.add())}
            />
          )}
        </Tabs>
        {acts && <div className="acts">{acts}</div>}
      </div>
      {host && ws && tab === 'ports' && (
        <Ports
          client={client}
          host={host}
          ports={ports}
        />
      )}
      {host && ws && tab === 'run' && (
        <Scripts
          ports={ports}
          client={client}
          host={host}
          ws={ws}
          tick={tick}
          run={d.run}
          stop={d.stop}
        />
      )}
      {ws && tab === 'terms' && (
        <div className="scripts">
          {!d.mine.length && <Empty>{t('dock.noTerms')}</Empty>}
          {d.mine.map((x) => (
            <section key={x.tid}>
              <div
                className="script-head"
                role="button"
                onClick={() => show(x.tid)}
              >
                <span className="title trunc">{d.nameOf(x)}</span>
                <span className="dim small last trunc">
                  {[x.host, wsLabel(ws)].join(' · ')}
                  <TermState row={d.rowOf(x)} />
                </span>
                <span
                  className="acts"
                  onClick={(e) => e.stopPropagation()}
                >
                  <IconButton
                    icon="x"
                    label={t('term.end')}
                    onClick={() => d.close(x)}
                  />
                </span>
              </div>
            </section>
          ))}
        </div>
      )}
      {(may ? d.terms : []).flatMap((x) => {
        if (!x.opened) return []
        const on = open && !min && tab === x.tid && d.mine.includes(x)
        return (
          <Boundary
            key={x.tid}
            close={() => d.close(x)}
            hidden={!on}
          >
            <Term
              client={client}
              host={x.host}
              argv={tmuxNew(tmuxName(x), x.dir)}
              active={on}
              onExit={(code) => (code === 0 ? d.close(x, true) : code !== -1 && d.end(x))}
              onSettle={d.seen}
            />
          </Boundary>
        )
      })}
    </div>
  )
}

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
  code?: number | null
  log?: string
  command?: string
  actions?: ReactNode
}
// One script, terminal-like (all mono, never chat's look): status dot, name, exit code, time and last output line; a click
// shows its command and log.
export function ScriptRow({ id, name, dot, state, host, changed, note, time, code, log, command, actions }: RowProps) {
  const open = opened.has(id)
  const toggle = () => (open ? opened.delete(id) : opened.add(id), changed())
  const last = lastLine(log)
  return (
    <section className={open ? 'open' : ''}>
      <div
        className="script-head"
        onClick={toggle}
      >
        <IconButton
          icon={open ? 'chevronDown' : 'chevronRight'}
          label={t('script.details')}
          aria-expanded={open}
        />
        <span
          className={`dot ${dot}`}
          role="img"
          title={state}
          aria-label={state}
        />
        <span className="title trunc">{name}</span>
        {note}
        {code != null && <span className={`exit${code ? ' err' : ' dim'}`}>{t('script.exit', { code })}</span>}
        {time && <span className="dim time">{time}</span>}
        <span
          className="mono dim last trunc"
          title={last}
        >
          {last}
        </span>
        {actions && (
          <span
            className="acts"
            onClick={(e) => e.stopPropagation()}
          >
            {actions}
          </span>
        )}
      </div>
      {open && (
        <>
          {command && (
            <div className="script-cmd">
              <code className="mono">{command}</code>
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
            <div className="dim small">{t('panel.noOutput')}</div>
          )}
        </>
      )}
    </section>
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

// The end of a listed terminal's line: its program runs, else its last output.
function TermState({ row }: { row?: WorkspaceTerm }) {
  useTick(!!row && !row.busy, true)
  return row && ` · ${row.busy ? t('dock.busy') : t('dock.ago', { ago: ago(Date.now() - row.at) })}`
}

// A run script's row: its title, status, and time (running: for how long; ended: how long ago, and how long it ran).
export const runRow = (s: ScriptState, now: number) => ({
  name: s.title ?? s.name,
  command: s.command,
  dot: dotOf(scriptPhase(s)),
  code: s.running ? undefined : s.code,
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
function Scripts({
  client,
  host,
  ws,
  ports,
  tick,
  run,
  stop,
}: {
  client: Client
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
  const names = list ? ['setup', 'teardown', ...list.map((r) => r.name)] : []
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
  useEffect(() => {
    const i = setInterval(() => bump((n) => n + 1), 30_000)
    return () => clearInterval(i)
  }, [])
  const now = Date.now()
  const setup = ws.setup
  const row = (name: string) => ({
    id: `${host}/${ws.id}/${name}`,
    host,
    changed: () => bump((n) => n + 1),
    log: logs[name],
  })

  if (err) return <div className="pad err">{err}</div>
  if (!list) return <Empty>{t('common.loading')}</Empty>
  return (
    <div className="scripts">
      <h4 className="group">{t('dock.setup')}</h4>
      <ScriptRow
        {...row('setup')}
        name="setup"
        dot={dotOf(setup?.state)}
        state={setupText(setup)}
        actions={
          <>
            <IconButton
              icon={setup?.state === 'running' ? 'refresh' : 'play'}
              label={setup?.state === 'running' ? t('panel.restart') : t('panel.run')}
              onClick={() => run('setup')}
            />
            {setup?.state === 'running' && (
              <IconButton
                icon="stop"
                label={t('panel.stop')}
                onClick={() => stop(['setup'])}
              />
            )}
          </>
        }
      />
      <ScriptRow
        {...row('teardown')}
        name="teardown"
        dot=""
        state={t('script.notRun')}
        note={<span className="dim small note trunc">{t('panel.teardownNote')}</span>}
      />
      <h4 className="group">{t('dock.scripts')}</h4>
      {!list.length && <Empty>{t('panel.noRun')}</Empty>}
      {list.map((s) => (
        <ScriptRow
          key={s.name}
          {...row(s.name)}
          {...runRow(s, now)}
          note={
            <>
              {s.default && <span className="dim small">{t('common.default')}</span>}
              {s.running
                && ports
                  .filter((p) => p.script === s.name)
                  .map((p) => (
                    <a
                      key={p.port}
                      className="port-link"
                      href={portUrl(p)}
                      onClick={(e) => (e.preventDefault(), e.stopPropagation(), links.host(portUrl(p), host))}
                    >
                      :{p.port}
                    </a>
                  ))}
            </>
          }
          actions={
            <>
              <IconButton
                icon={s.running ? 'refresh' : 'play'}
                label={s.running ? t('panel.restart') : t('panel.run')}
                onClick={() => run(s.name)}
              />
              {s.running && (
                <IconButton
                  icon="stop"
                  label={t('panel.stop')}
                  onClick={() => stop([s.name])}
                />
              )}
            </>
          }
        />
      ))}
    </div>
  )
}

// The Ports tab: each port a row, as a script's (terminal-like): the port, its process and who started it, copy and
// open. On a remote host, open forwards it (client/loopback.ts).
function Ports({ client, host, ports }: { client: WsClient; host: string; ports: WorkspacePort[] }) {
  return (
    <div className="scripts">
      {ports.map((p) => (
        <section key={p.port}>
          <div className="script-head port-head">
            <span className="port">:{p.port}</span>
            <span className="dim trunc">
              {p.name} · {portWho(p)} · {t('ports.pid', { pid: p.pid })}
            </span>
            <span className="acts">
              <button
                className="ghost small"
                onClick={() => void copy(macUrl(portUrl(p), linkVia(host), (h, x, v6) => client.forwardPort(h, x, v6)))}
              >
                {t('ports.copy')}
              </button>
              <button
                className="sm"
                onClick={() => links.host(portUrl(p), host)}
              >
                {t('ports.open')}
              </button>
            </span>
          </div>
        </section>
      ))}
      {host !== 'local' && <div className="dim small pad">{t('ports.viaHost', { host })}</div>}
    </div>
  )
}

export const scriptTitle = (s: ScriptState) => s.title ?? s.name
