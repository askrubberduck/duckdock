/** @jsxImportSource react */
// The dock at the bottom of the right column, for the selected workspace: Run (setup and teardown, then the run
// scripts) and terminal tabs, each a tmux session in the workspace dir. Its height and shown state are prefs
// (⌘J toggles).
import { memo, type ReactNode, useEffect, useRef, useState } from 'react'

import { SCRIPT_ROLE, scriptPhase, scriptState } from '../client/look.ts'
import { macUrl } from '../client/loopback.ts'
import { portUrl, portWho } from '../client/ports.ts'
import { waitPort } from '../client/scope.ts'
import { ago, ANSI, key, timer, setupText, tail, msg, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import type { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import type { Result, ScriptState, SetupState, Workspace, WorkspaceId, WorkspacePort } from '../protocol.ts'
import { links } from './markdown.tsx'
import { linkVia } from './modals.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { copy, isRemote } from './tauri.ts'
import { Term } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Boundary, Empty, IconButton, Resizer, Tab, Tabs } from './ui/ui.tsx'

type WsClient = ReturnType<typeof createWsClient>
type DockTab = 'run' | 'ports' | number // number: a terminal's id
export interface DockWs {
  host: string
  id: WorkspaceId
  dir: string
}
interface DockTerm extends DockWs {
  tid: number
  n: number
} // n: its number in the workspace, the tmux name's

const tmuxName = (x: DockTerm) => `dd-${x.id}-${x.n}`

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
// seen: a terminal's command done (term.tsx onSettle). ports: the workspace's count; its last one gone, the Ports tab
// goes back to Run, so a port listening again does not take the dock back to it.
export function useDock(client: WsClient, ws: DockWs | null, refresh: () => void, seen: () => void, ports = 0) {
  const [tab, setTab] = useState<DockTab>('run')
  useEffect(() => void (!ports && setTab((v) => (v === 'ports' ? 'run' : v))), [ports])
  const [terms, setTerms] = useState<DockTerm[]>([])
  const next = useRef(1)
  const show = (x: DockTab) => (setPrefs({ sideOpen: true, dockMin: false }), setTab(x))
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notifyError(e))
  const mine = terms.filter((x) => ws && key(x.host, x.id) === key(ws.host, ws.id))
  return {
    tab: typeof tab === 'number' && !mine.some((x) => x.tid === tab) ? 'run' : tab, // another workspace's terminal
    mine,
    terms,
    show,
    seen,
    add(at = ws) {
      if (!at) return
      const tid = next.current++
      setTerms((ts) => {
        const used = new Set(ts.filter((x) => x.host === at.host && x.id === at.id).map((x) => x.n))
        let n = 1
        while (used.has(n)) n++
        return [...ts, { ...at, tid, n }]
      })
      show(tid)
    },
    // exited: the shell ended its tmux session; else closing the tab ends it
    close(x: DockTerm, exited = false) {
      setTerms((ts) => ts.filter((y) => y.tid !== x.tid))
      setTab((v) => (v === x.tid ? 'run' : v))
      if (!exited)
        client
          .openPty(
            x.host,
            ['tmux', 'kill-session', '-t', tmuxName(x)],
            80,
            24,
            () => {},
            () => {},
          )
          .catch(() => {})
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
  const [scripts, setScripts] = useState<ScriptState[]>([])
  const k = ws && key(ws.host, ws.id)
  useEffect(() => setScripts([]), [k])
  useEffect(() => {
    if (!ws) return
    let live = true
    client.call(ws.host, 'script.list', { workspace: ws.id }).then(
      (r) => live && setScripts(r.run),
      () => {},
    )
    return () => void (live = false)
  }, [k, tick, ws?.running])
  return scripts
}

// acts: the bar's end (main.tsx: run); ports: the workspace's listening ports (hostd host.ports)
type DockProps = {
  client: WsClient
  d: Docked
  host?: string
  ws?: Workspace
  ports?: WorkspacePort[]
  tick: number
  acts?: ReactNode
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
      className="right"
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
export function Dock({ client, d, host, ws, ports = [], tick, acts }: DockProps) {
  const open = !!ws,
    min = !!prefs().dockMin
  const show = d.show
  const tab = d.tab === 'ports' && !ports.length ? 'run' : d.tab // its last port gone: back to Run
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
          {d.mine.map((x) => (
            <Tab
              key={x.tid}
              on={tab === x.tid}
              onClick={() => show(x.tid)}
              close={() => d.close(x)}
            >
              {t('tab.shell', { id: x.n })}
            </Tab>
          ))}
          {!isRemote && ( // no terminal on a paired device
            <IconButton
              icon="plus"
              label={t('dock.newTerm')}
              onClick={() => (setPrefs({ dockMin: false }), d.add())}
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
      {d.terms.map((x) => {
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
              argv={['tmux', 'new', '-A', '-s', tmuxName(x), '-c', x.dir]}
              active={on}
              onExit={(code) => code === 0 && d.close(x, true)}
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
const LINK = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g
// The log's http(s) URLs as links, opened as a chat's are (markdown.tsx); host: a remote dev server's goes through it.
function linked(text: string, host: string) {
  const out: ReactNode[] = []
  let at = 0
  for (const m of text.matchAll(LINK)) {
    const url = m[0]
    out.push(
      text.slice(at, m.index),
      <a
        key={m.index}
        href={url}
        rel="noreferrer"
        onClick={(e) => (e.preventDefault(), links.host(url, host))}
      >
        {url}
      </a>,
    )
    at = m.index + url.length
  }
  return [...out, text.slice(at)]
}

// memo: the row's ticking clock neither re-links the log nor scrolls it back down.
const Log = memo(function Log({ text, host }: { text?: string; host: string }) {
  return text ? (
    <pre
      className="log"
      ref={(el) => void (el && (el.scrollTop = el.scrollHeight))}
    >
      {linked(text, host)}
    </pre>
  ) : (
    <div className="dim small">{t('panel.noOutput')}</div>
  )
})

// The last non-empty line of a log (already ANSI-stripped).
const lastLine = (s = '') => ((s = s.trimEnd()), s.slice(s.lastIndexOf('\n') + 1).trim())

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
          <Log
            text={log}
            host={host}
          />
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
  const [list, setList] = useState<Result<'script.list'> | null>(null)
  const [err, setErr] = useState('')
  const [logs, setLogs] = useState<Record<string, string>>({})
  const [, bump] = useState(0)
  useEffect(() => {
    setList(null)
    setLogs({})
    return client.on((u) => {
      if (u.type === 'script' && u.host === host && u.workspace === ws.id)
        setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? '') + u.chunk.replace(ANSI, '')) }))
    })
  }, [host, ws.id])
  useEffect(() => {
    let live = true
    client.call(host, 'script.list', { workspace: ws.id }).then(
      (r) => live && (setList(r), setErr('')),
      (e) => live && setErr(msg(e)),
    )
    return () => void (live = false)
  }, [host, ws.id, tick, ws.running]) // running: a script another client started
  const names = list ? ['setup', 'teardown', ...list.run.map((r) => r.name)] : []
  useEffect(() => {
    let live = true
    for (const name of names) {
      client.call(host, 'script.log', { workspace: ws.id, name }).then(
        (r) => live && setLogs((l) => ({ ...l, [name]: tail(r.text.replace(ANSI, '')) })),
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
      {!list.run.length && <Empty>{t('panel.noRun')}</Empty>}
      {list.run.map((s) => (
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
