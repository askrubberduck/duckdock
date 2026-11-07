/** @jsxImportSource react */
// Settings › Agents (host): one row per agent (and gh, and TypeSafe: the factory's decision model), opened in place: its sign-in (CLI login or an API key kept
// as a hostd secret behind a ${secret:NAME} env reference), details from the CLI, plan usage, defaults, proxy and
// paths, and the agent's own env. Everything here is the switched host's; the loadout is app-wide (models.tsx).
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'

import type { Installable } from '../client/install.ts'
import { creditsText, resetText, usageNote, windowLabel, type Slot } from '../client/models.ts'
import { loginCmd, type LoginKind } from '../client/native.ts'
import { detailId, detailsOf, runningOf, strip, type RunLine } from '../client/running.ts'
import {
  ctxLevel,
  ctxPct,
  getVersion,
  lastLines,
  loadUpdates,
  notify,
  span,
  state,
  subscribe,
  taskAge,
  tokens,
  windowLevel as level,
} from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { locale, t, usd, type MsgKey } from '../i18n/index.ts'
import {
  isV1,
  AGENT_HOME,
  AGENTS,
  TYPESAFE_KEY,
  TYPESAFE_MODEL,
  TYPESAFE_URL,
  STYLES,
  type AgentAuth,
  type AgentKind,
  type AgentSettings,
  type AgentUsage,
  type HostSettings,
  type HostStatus,
  type Session,
  type SessionEvent,
  type ToolStatus,
  type UsageWindow,
} from '../protocol.ts'
import { load, peek, slotsFor } from './models.tsx'
import {
  AutoField,
  Dirty,
  Err,
  KV,
  Mark,
  msg,
  objOf,
  patch,
  remember,
  rowsOf,
  Sec,
  useHostSettings,
  useLoad,
  useSave,
  useStatus,
  empty,
  type Rows,
} from './settings.tsx'
import { AgentGlyph, Chev, Icon, type IconName } from './ui/icons.tsx'
import { MenuButton, Popover, Seg, type MenuItems } from './ui/menu.tsx'
import { Confirm, ConfirmDialog, IconButton, Switch } from './ui/ui.tsx'

// API-key sign-in: the env name the agent reads and the hostd secret that holds the key. codex: app-server
// reads neither CODEX_API_KEY nor OPENAI_API_KEY (account/read stays empty with either), and logging in with a
// key would replace the host's ChatGPT login in ~/.codex/auth.json, so codex has no API-key mode.
export const API_KEY: Partial<Record<AgentKind, { env: string; secret: string }>> = {
  claude: { env: 'ANTHROPIC_API_KEY', secret: 'CLAUDE_API_KEY' },
}
// OpenCode reads provider keys from env; each is a secret named OPENCODE_<VAR>.
const PROVIDER_KEYS = ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']
const ref = (name: string) => `\${secret:${name}}`
const apiMode = (a: AgentKind, hs: HostSettings | null | undefined) =>
  !!API_KEY[a] && hs?.agents?.[a]?.env?.[API_KEY[a]!.env] === ref(API_KEY[a]!.secret)

// Usage display.
// The agent's usage, fetched on open (hostd caches 60 s) and kept live by usage notifications. The last
// reading with windows or credits seen per host/agent shows at once while the fetch runs (switching chats),
// and stays when a later fetch fails or comes back empty.
const seen = new Map<string, AgentUsage>()
const good = (u: AgentUsage) => u.windows.length > 0 || !!u.credits
function useUsage(
  client: Client,
  host: string,
  agent: AgentKind,
  on: boolean,
): [AgentUsage | null, (refresh?: boolean) => void] {
  const [u, set] = useState<{ k: string; u: AgentUsage } | null>(null)
  const setU = (x: { k: string; u: AgentUsage }) => {
    if (good(x.u)) seen.set(x.k, x.u)
    set(good(x.u) || !seen.has(x.k) ? x : { k: x.k, u: seen.get(x.k)! })
  }
  const k = `${host}/${agent}`
  const get = (refresh = false) =>
    void client.call(host, 'agent.usage', { agent, ...(refresh && { refresh }) }).then(
      (r) => setU({ k, u: r }),
      (e) => setU({ k, u: { windows: [], error: msg(e), fetchedAt: Date.now() } }),
    )
  useEffect(() => void (on && get()), [k, on])
  useEffect(
    () =>
      client.on((x) => void (x.type === 'usage' && x.host === host && x.agent === agent && setU({ k, u: x.usage }))),
    [k],
  )
  return [u?.k === k ? u.u : (seen.get(k) ?? null), get]
}

// When the usage was read; live: usage notifications keep it current.
const Updated = ({ u }: { u: AgentUsage }) => (
  <span className="dim small">
    {t('usage.updated', {
      time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }),
    })}
    {u.live ? ` · ${t('usage.live')}` : ''}
  </span>
)

function Meters({ u }: { u: AgentUsage }) {
  return (
    <>
      {u.windows.map((w) => (
        <div
          key={w.label}
          className={`meter-row level ${level(w)}`}
        >
          <span className="meter-label">{windowLabel(w.label)}</span>
          <span
            className="meter"
            role="meter"
            aria-label={windowLabel(w.label)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={w.usedPercent ?? undefined}
          >
            <span style={{ width: `${Math.min(100, w.usedPercent ?? 0)}%` }} />
          </span>
          <span className="meter-pct mono">{w.usedPercent === null ? '?' : `${w.usedPercent}%`}</span>
          <span className="dim small">{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
        </div>
      ))}
      {u.credits && (
        <div className="meter-row">
          <span className="meter-label">{t('usage.credits')}</span>
          <span>{creditsText(u.credits)}</span>
        </div>
      )}
    </>
  )
}

// The composer's context ring: how full the chat's context window is (hollow before the agent reported it, and
// in a new chat). Its popover (also ⌘U) holds the context bar with Compact, then the agent's plan limits.
// compact: absent while the chat is busy; refused by hostd then anyway. cost: the chat's total, where shown (showCost).
export function ContextChip({
  client,
  host,
  agent,
  session,
  open,
  setOpen,
  keyHint,
  compact,
  details,
  cost,
}: {
  client: Client
  host: string
  agent: AgentKind
  session?: Session
  open: boolean
  setOpen: (o: boolean) => void
  keyHint: string
  compact?: () => unknown
  details: () => void
  cost?: number
}) {
  const [u] = useUsage(client, host, agent, true)
  const c = session?.context
  const pct = c ? ctxPct(c) : null
  const tip = pct === null ? t('ctx.tipNone', { agent, host }) : t('ctx.tip', { pct })
  const R = 6,
    L = 2 * Math.PI * R
  return (
    <span className="usage-chip-wrap">
      <button
        type="button"
        className={`ghost ctx-ring level ${pct === null ? '' : ctxLevel(pct)}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={tip}
        title={`${tip} (${keyHint})`}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          aria-hidden="true"
        >
          <circle
            cx="8"
            cy="8"
            r={R}
            className="ctx-track"
          />
          {pct !== null && (
            <circle
              cx="8"
              cy="8"
              r={R}
              className="ctx-fill"
              strokeDasharray={`${(L * Math.max(pct, 2)) / 100} ${L}`}
              transform="rotate(-90 8 8)"
            />
          )}
        </svg>
      </button>
      {open && (
        // right-aligned over the ring
        <Popover
          side="up"
          close={() => setOpen(false)}
          className="usage-pop ctx-pop"
          role="dialog"
          aria-label={t('ctx.title')}
          anchor={(el) => {
            const r = el.parentElement!.getBoundingClientRect()
            return new DOMRect(r.right - el.offsetWidth, r.y, el.offsetWidth, r.height)
          }}
        >
          {session && (
            <>
              <div className="usage-pop-head">
                <b>{t('ctx.title')}</b>
                <span className="grow" />
                <span className="mono">{c ? `${tokens(c.used)} / ${tokens(c.window)} (${pct}%)` : '—'}</span>
              </div>
              {c && (
                <span className={`ctx-meter level ${ctxLevel(pct!)}`}>
                  <span
                    className="meter"
                    role="meter"
                    aria-label={t('ctx.title')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct!}
                  >
                    <span style={{ width: `${pct}%` }} />
                    {c.compactAt && c.compactAt < c.window && (
                      <i
                        className="ctx-mark"
                        style={{ left: `${(c.compactAt / c.window) * 100}%` }}
                        title={t('ctx.compactAt', { n: tokens(c.compactAt) })}
                      />
                    )}
                  </span>
                </span>
              )}
              <div className="usage-pop-head">
                <span className="dim ctx-note">
                  {!c
                    ? t('ctx.none')
                    : c.compactAt
                      ? t('ctx.untilCompact', { n: tokens(Math.max(0, c.compactAt - c.used)) })
                      : t('ctx.left', { n: tokens(Math.max(0, c.window - c.used)) })}
                  {' · '}
                  {t('ctx.age', { d: span(Date.now() - session.createdAt) })}
                  {cost !== undefined && (
                    <span title={t('chat.costTip')}>
                      {' · '}
                      {t('chat.cost', { usd: usd(cost) })}
                    </span>
                  )}
                </span>
                <span className="grow" />
                {c
                  && (compact ? (
                    <Confirm
                      label={t('ctx.compact')}
                      act={compact}
                    />
                  ) : (
                    <button
                      disabled
                      title={t('ctx.busy')}
                    >
                      {t('ctx.compact')}
                    </button>
                  ))}
              </div>
              <div className="mi-sep" />
            </>
          )}
          <div className="usage-pop-head">
            <b>{t('ctx.limits')}</b>
            {u?.account?.plan && <span className="dim">· {u.account.plan}</span>}
            <span className="grow" />
            {u && <Updated u={u} />}
          </div>
          {!u ? (
            <div className="dim">{t('common.loading')}</div>
          ) : u.account?.kind === 'apiKey' ? (
            <p className="dim">
              {t('usage.perToken')} {consoleOf(agent)}
            </p>
          ) : (
            <>
              {/* credits are a real balance, not a cost estimate: shown whatever showCost says */}
              <Meters u={u} />
              {!good(u) && <p className="dim">{usageNote(u)}</p>}
            </>
          )}
          <div>
            <button
              type="button"
              className="link dim"
              onClick={() => (setOpen(false), details())}
            >
              <Icon
                name="settings"
                size={12}
              />{' '}
              {t('ctx.details')}
            </button>
          </div>
        </Popover>
      )}
    </span>
  )
}

// A task's kind icon, in place of running.ts's text glyph (the TUI's); the spinner only says running, circleX failed.
const KIND_ICON: Record<RunLine['kind'], IconName> = { agent: 'sparkles', bash: 'terminal', script: 'play' }
const TaskState = ({
  status,
  kind,
}: {
  status: 'running' | 'completed' | 'failed' | 'stopped'
  kind: RunLine['kind']
}) => (
  <>
    <span className={`run-glyph${status === 'failed' ? ' err' : ''}`}>
      {status === 'running' ? (
        <span className="spin" />
      ) : (
        <Icon
          name={status === 'failed' ? 'circleX' : KIND_ICON[kind]}
          size={12}
        />
      )}
    </span>
    <span className={status === 'running' ? 'ok' : status === 'failed' ? 'err' : 'dim'}>{t(`tasks.${status}`)}</span>
  </>
)

// What runs in the open chat, above its composer while anything does (client/running.ts). A line opens the tasks
// popover at it: the chat's background tasks, the picked one's output tail (polled every 2 s while open) and Stop
// for a running one, then the agents running in the turn. Run scripts are not chat: the dock and the status bar show them.
export function RunningStrip({
  client,
  host,
  session,
  events,
}: {
  client: Client
  host: string
  session: Session
  events: SessionEvent[]
}) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<string>()
  const [out, setOut] = useState<{ for: string; text: string }>()
  const [now, setNow] = useState(Date.now)
  const all = runningOf(session, events, [], now),
    { lines, more } = strip(all),
    items = detailsOf(session, all)
  const picked = items.find((x) => x.id === sel) ?? items[0],
    task = picked?.task
  useEffect(() => {
    if (!all.length) return
    const i = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(i)
  }, [!all.length])
  useEffect(() => {
    if (!open || !task) return
    const id = task.id
    const load = () =>
      client.call(host, 'session.taskOutput', { session: session.id, task: id }).then(
        (r) => setOut({ for: id, text: r.text }),
        () => {},
      )
    void load()
    const timer = setInterval(load, 2000)
    return () => clearInterval(timer)
  }, [open, host, session.id, task?.id])
  if (!all.length && !open) return null
  const stop = (id: string) =>
    client
      .call(host, 'session.stopTask', { session: session.id, task: id })
      .catch((e: Error) => notify(msg(e), 'error'))
  const pick = (x: RunLine) => (setSel(detailId(x)), setOpen(true))
  return (
    <span
      className="run-strip"
      role="region"
      aria-label={t('tasks.title')}
    >
      {lines.map((x, i) => (
        <button
          type="button"
          key={i}
          className={`ghost run-line ${x.kind}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => pick(x)}
        >
          <span className="run-glyph">
            <span className="spin" />
          </span>
          <span className="run-glyph">
            <Icon
              name={KIND_ICON[x.kind]}
              size={12}
            />
          </span>
          <span className="run-text">{x.text.slice(2)}</span>
          {!i && <span className="dim small">{t('run.openClick')}</span>}
        </button>
      ))}
      {more > 0 && (
        <button
          type="button"
          className="ghost run-line dim"
          onClick={() => pick(all[3]!)}
        >
          {t('run.more', { n: more })}
        </button>
      )}
      {open && (
        <Popover
          side="up"
          anchor={(el) => el.parentElement!.getBoundingClientRect()}
          close={() => setOpen(false)}
          className="usage-pop tasks-pop"
          role="dialog"
          aria-label={t('tasks.title')}
        >
          <div className="usage-pop-head">
            <b>{t('tasks.title')}</b>
          </div>
          {!items.length && <div className="dim">{t('tasks.none')}</div>}
          {items.map(({ id, task: x, line }) =>
            x ? (
              <button
                type="button"
                key={id}
                className="ghost task-row"
                aria-pressed={x === task}
                onClick={() => setSel(id)}
              >
                <TaskState
                  status={x.status}
                  kind={x.kind}
                />
                <span className="dim">{t(`tasks.${x.kind}`)}</span>
                <span className="task-desc">
                  {(x.name ?? x.agentType) && <span className="agent-name">{x.name ?? x.agentType} · </span>}
                  {x.description}
                </span>
                <span className="dim mono">{taskAge(x, now)}</span>
              </button>
            ) : (
              line && (
                // an agent in the turn: its step, no output to show
                <button
                  type="button"
                  key={id}
                  className="ghost task-row"
                  aria-pressed={line === picked?.line}
                  onClick={() => setSel(id)}
                >
                  <TaskState
                    status="running"
                    kind="agent"
                  />
                  <span className="dim">{t('tasks.agent')}</span>
                  <span className="task-desc">{line.text.slice(2)}</span>
                  <span />
                </button>
              )
            ),
          )}
          {task?.command && (
            <div
              className="task-cmd mono dim"
              title={task.command}
            >
              $ {task.command}
            </div>
          )}
          {task && (
            <pre className="log task-out">
              {out?.for === task.id ? lastLines(out.text) || t('panel.noOutput') : t('common.loading')}
            </pre>
          )}
          {task?.status === 'running' && (
            <div className="usage-pop-head">
              <span className="grow" />
              <Confirm
                danger
                label={t('tasks.stop')}
                act={() => stop(task.id)}
              />
            </div>
          )}
        </Popover>
      )}
    </span>
  )
}

const consoleOf = (a: AgentKind) => {
  const host = a === 'codex' ? 'platform.openai.com' : 'console.anthropic.com'
  return (
    <a
      href={`https://${host}`}
      target="_blank"
      rel="noreferrer"
    >
      {host}
    </a>
  )
}

// agy has no usage API; opencode none without an OpenRouter key
const noUsage = (a: AgentKind, u: AgentUsage | null) =>
  a === 'antigravity' || (a === 'opencode' && (!u || (!!u.error && !u.credits)))
// off: why none is fetched (host offline, agent not installed), shown in place of "loading".
function UsageBody({ u, a, off, api }: { u: AgentUsage | null; a: AgentKind; off?: string; api?: boolean }) {
  return !u ? (
    <div className="dim">{off ?? t('common.loading')}</div>
  ) : api || u.account?.kind === 'apiKey' ? (
    <p className="dim">
      {t('usage.perToken')} {consoleOf(a)}
    </p>
  ) : (
    <>
      {u.account?.plan && <div className="dim small">{t('usage.plan', { plan: u.account.plan })}</div>}
      <Meters u={u} />
      {u.error && !u.windows.length && <p className="dim">{usageNote(u)}</p>}
    </>
  )
}
type UsageOf = ReturnType<typeof useUsage>
function Usage({
  usage: [u, get],
  a,
  connected,
  off,
  api,
}: {
  usage: UsageOf
  a: AgentKind
  connected: boolean
  off?: string
  api: boolean
}) {
  if (noUsage(a, u)) return null
  const head = u && (
    <>
      <span className="grow" />
      <Updated u={u} />
      <IconButton
        icon="refresh"
        label={t('common.refresh')}
        disabled={!connected}
        onClick={() => get(true)}
      />
    </>
  )
  return (
    <Sec
      id="usage"
      title={t('usage.title')}
      head={head}
    >
      <UsageBody
        u={u}
        a={a}
        off={off}
        api={api}
      />
    </Sec>
  )
}

// One host's agent in the usage report's plan limits (report.tsx), fetched on mount; onUsage: its reading, for the summary.
export function PlanCard({
  client,
  host,
  agent,
  connected,
  onUsage,
}: {
  client: Client
  host: string
  agent: AgentKind
  connected: boolean
  onUsage: (u: AgentUsage | null) => void
}) {
  const [u] = useUsage(client, host, agent, connected)
  useEffect(() => onUsage(u), [u])
  if (noUsage(agent, u)) return null
  return (
    <div className="plan-card">
      <div className="usage-pop-head">
        <b>{agent}</b>
        <span className="dim">
          {host}
          {u?.account?.email ? ` · ${u.account.email}` : ''}
        </span>
        <span className="grow" />
        {u && <Updated u={u} />}
      </div>
      <UsageBody
        u={u}
        a={agent}
        off={connected ? undefined : t('usage.offline', { host })}
      />
    </div>
  )
}

// A write-only key: a secret plus the agent env entry referencing it, saved together with one mark.
function KeyField({
  name,
  envVar,
  secrets,
  used,
  save,
}: {
  name: string
  envVar: string
  secrets: { name: string; updatedAt: number }[] | null
  used: boolean
  save: (value: string | null | undefined, use: boolean) => Promise<boolean> // value undefined: the secret stays as it is
}) {
  const [v, setV] = useState('')
  const [edit, setEdit] = useState(false)
  const [ask, setAsk] = useState(false)
  const set = secrets?.find((x) => x.name === name)
  const del = (
    <>
      <button
        type="button"
        onClick={() => setAsk(true)}
      >
        {t('common.remove')}
      </button>
      {ask && (
        <ConfirmDialog
          text={t('confirm.removeSecret', { name })}
          act={() => save(null, false)}
          close={() => setAsk(false)}
        />
      )}
    </>
  )
  if (set && used && !edit) {
    return (
      <div className="key-row">
        <span className="mono">{envVar}</span>
        <span className="dim small grow">
          {t('agents.keySet', { date: new Date(set.updatedAt).toLocaleDateString(locale()) })}
        </span>
        <button onClick={() => setEdit(true)}>{t('settings.secrets.replace')}</button>
        {del}
      </div>
    )
  }
  return (
    <form
      className="key-row"
      onSubmit={(e) => (e.preventDefault(), save(v, true).then((ok) => ok && (setV(''), setEdit(false))))}
    >
      <span className="mono">{envVar}</span>
      <input
        type="password"
        className="grow"
        autoComplete="new-password"
        name={`key-${envVar}`}
        placeholder={t('agents.keyPlaceholder')}
        value={v}
        onChange={(e) => setV(e.target.value)}
        required={!set || used}
      />
      {set && !used && !v ? (
        <>
          <button
            type="button"
            className="primary"
            onClick={() => save(undefined, true)}
          >
            {t('agents.useSaved')}
          </button>
          {del}
        </>
      ) : (
        <button className="primary">{t('common.save')}</button>
      )}
      {edit && (
        <button
          type="button"
          onClick={() => setEdit(false)}
        >
          {t('common.cancel')}
        </button>
      )}
    </form>
  )
}

// A missing tool's Install (or an opencode v1's upgrade): a terminal tab on the host running its method (client/install.ts).
// upgrade: the tool is there but too old, so the button says so rather than "Install".
export function InstallButton({
  tool,
  host,
  install,
  upgrade,
}: {
  tool: Installable
  host: string
  install: (t: Installable) => void
  upgrade?: boolean
}) {
  return (
    <button
      className="ghost"
      title={t(upgrade ? 'install.upgradeTip' : 'install.tip', { tool, host })}
      onClick={() => install(tool)}
    >
      <Icon
        name="arrowDown"
        size={12}
      />{' '}
      {t(upgrade ? 'install.upgrade' : 'install.button')}
    </button>
  )
}
// A newer version of an installed tool (tool.updates, asked when the page opens): its update in a terminal tab, the way
// the tool was installed (client/install.ts updateCmd).
export function UpdateButton({
  tool,
  host,
  x,
  install,
}: {
  tool: Installable
  host: string
  x: ToolStatus | null | undefined
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
}) {
  useSyncExternalStore(subscribe, getVersion)
  const version = state.updates.get(host)?.latest[tool]
  return version && x ? (
    <button
      className="ghost"
      title={t('install.updateTip', { tool, host, version })}
      onClick={() => install(tool, { via: x.via })}
    >
      <Icon
        name="arrowUp"
        size={12}
      />{' '}
      {t('install.update', { version })}
    </button>
  ) : null
}
// A tool to (re)install: missing, or opencode still on v1.
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) =>
  !x || (tool === 'opencode' && isV1(x.version))

// Advanced: proxy & paths, typed fields over the agent's own env (the raw editor below lists them too): its home
// dir, proxy base URL and write-only keys (a hostd secret <AGENT>_<VAR> behind a ${secret:…} reference). opencode
// reads no single base URL; its provider keys are its sign-in.
const ADV: Record<AgentKind, { base?: string; keys: string[] }> = {
  claude: { base: 'ANTHROPIC_BASE_URL', keys: ['ANTHROPIC_AUTH_TOKEN'] },
  codex: { base: 'OPENAI_BASE_URL', keys: ['OPENAI_API_KEY'] },
  opencode: { keys: [] },
  antigravity: { keys: [] },
}

// A new chat's model, by name: the loadout's slot wins, then the host's setting, then the CLI's own default.
export function defaultModel(list: ReturnType<typeof peek>, slot: Slot | undefined, cur: AgentSettings) {
  const id = slot?.model ?? cur.model ?? list?.models.find((m) => m.isDefault)?.id
  return list?.models.find((x) => x.id === id)?.name ?? id
}

type Row = AgentKind | 'gh' | 'typesafe'
type Chip = 'ok' | 'missing' | 'unknown' | 'notInstalled' | 'offline' | 'keySet' | 'noKey'
const chipOf = (st: HostStatus | null, connected: boolean, tool: unknown, auth?: AgentAuth): Chip =>
  !st ? (connected ? 'unknown' : 'offline') : !tool ? 'notInstalled' : (auth?.auth ?? 'unknown')
const CHIP_CLASS: Record<Chip, string> = {
  ok: 'ok',
  missing: 'warn',
  unknown: '',
  notInstalled: '',
  offline: '',
  keySet: 'ok',
  noKey: 'warn',
}
const shortVersion = (v?: string | null) => v?.match(/\d+(\.\d+)+/)?.[0] ?? v ?? ''

// One line per tool; a press opens it in place (one at a time).
function RowHead({
  id,
  chip,
  version,
  model,
  usage,
  open,
  toggle,
  action,
}: {
  id: Row
  chip: Chip
  version?: string | null
  model?: string
  usage?: ReactNode
  open?: boolean
  toggle?: () => void
  action?: ReactNode
}) {
  const inner = (
    <>
      {id === 'gh' || id === 'typesafe' ? (
        <Icon
          name="plug"
          size={18}
        />
      ) : (
        <AgentGlyph
          agent={id}
          size={18}
        />
      )}
      <span className="agent-id">
        <b>{id === 'gh' ? 'GitHub' : id === 'typesafe' ? 'TypeSafe' : id}</b>
        {version && <span className="dim small mono">{shortVersion(version)}</span>}
      </span>
      <span className={`badge ${CHIP_CLASS[chip]}`}>{t(`agents.chip.${chip}`)}</span>
      {model && <span className="dim small agent-model">{model}</span>}
      <span className="grow" />
      {usage}
    </>
  )
  return toggle ? (
    <button
      type="button"
      className="agent-sum ghost"
      aria-expanded={open}
      onClick={toggle}
    >
      {inner}
      <Chev />
    </button>
  ) : (
    <div className="agent-sum">
      {inner}
      {action}
    </div>
  )
}

// The row's usage: its fullest plan window.
function MiniUsage({ u }: { u: AgentUsage | null }) {
  const w = u?.windows.reduce<UsageWindow | null>(
    (x, y) => ((y.usedPercent ?? -1) > (x?.usedPercent ?? -1) ? y : x),
    null,
  )
  if (w?.usedPercent == null) return null
  return (
    <span
      className={`mini-meter level ${level(w)}`}
      title={`${windowLabel(w.label)} ${w.usedPercent}%`}
    >
      <span className="meter">
        <span style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
      </span>
      <span className="meter-pct mono">{w.usedPercent}%</span>
    </span>
  )
}

function AgentBody({
  client,
  h,
  a,
  hs,
  st,
  setHost,
  recheck,
  reloadSettings,
  login,
  install,
  file,
  usage,
}: {
  client: Client
  h: HostState
  a: AgentKind
  hs: HostSettings
  st: HostStatus | null
  setHost: (p: unknown) => Promise<unknown>
  recheck: () => void
  reloadSettings: () => void
  login: (device?: boolean) => void
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  file?: ReactNode
  usage: UsageOf
}) {
  const host = h.name
  const cur: AgentSettings = hs.agents?.[a] ?? {}
  const auth: AgentAuth | undefined = st?.agents[a]
  const tool = st?.tools[a]
  const s = useSave()
  const sign = useSave()
  const adv = useSave()
  const homeS = useSave() // its own: its error shows under the field
  const envSave = useSave()
  const [secrets, , reloadSecrets] = useLoad(
    () => remember(`${host}/secrets`, client.call(host, 'secret.list', {})),
    [host, h.connected],
    [host],
  )
  const [draft, setDraft] = useState<Rows | null>(null)
  const api = apiMode(a, hs)
  const [want, setWant] = useState<'cli' | 'api' | null>(null)
  const mode = want ?? (api ? 'api' : 'cli')
  const set = (k: keyof AgentSettings) => (v: string) => s.go(() => setHost({ agents: { [a]: { [k]: v || null } } }))
  // A typed save lands in an open raw-env draft too, which keeps its other edits. Names match trimmed, as the
  // draft's save reads them: every row naming k goes, one [k, v] takes the first one's place.
  const inDraft = (k: string, v: string | null) =>
    setDraft((d) => {
      if (!d) return d
      const i = d.findIndex(([x]) => x.trim() === k),
        rest = d.filter(([x]) => x.trim() !== k)
      if (v !== null) rest.splice(i < 0 ? rest.length : i, 0, [k, v])
      return rest
    })
  // Secret and env entry in one action. The reference goes before its secret does: an env never points at a
  // deleted secret, and a failed delete leaves an unused key that Remove clears again.
  const key = (envVar: string, name: string) => (value: string | null | undefined, use: boolean) =>
    sign.go(async () => {
      if (value) await client.call(host, 'secret.set', { name, value })
      await setHost({ agents: { [a]: { env: { [envVar]: use ? ref(name) : null } } } })
      inDraft(envVar, use ? ref(name) : null)
      if (value === null) await client.call(host, 'secret.delete', { name })
      setWant(null)
      void reloadSecrets()
    })
  const envSet =
    (k: string, sv = adv) =>
    (v: string) =>
      sv.go(() => setHost({ agents: { [a]: { env: { [k]: v || null } } } }).then(() => inDraft(k, v || null)))
  const toCli = () => (setWant('cli'), api && key(API_KEY[a]!.env, API_KEY[a]!.secret)(undefined, false))
  const envRows = draft ?? rowsOf(cur.env)
  const envPatch = patch(cur.env, objOf(envRows))
  const cmd = loginCmd(a, tool?.path).join(' ')
  const run = (
    // the bare command; its path in the tooltip
    <button
      disabled={!h.connected || !tool}
      title={t('settings.hosts.loginTip', { host, command: cmd })}
      onClick={() => login()}
    >
      <Icon
        name="play"
        size={10}
      />{' '}
      {t('agents.run', { command: loginCmd(a).join(' ') })}
    </button>
  )
  const a2 = ADV[a]
  return (
    <>
      <Sec
        id="signin"
        title={t('agents.signin')}
        head={
          <>
            <span className="grow" />
            {file}
            <Mark s={sign} />
          </>
        }
      >
        {a !== 'opencode' && a !== 'antigravity' && (
          <div
            className="auth-cards"
            role="radiogroup"
            aria-label={t('agents.signin')}
          >
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'cli'}
              className={`auth-card${mode === 'cli' ? ' on' : ''}`}
              onClick={toCli}
              disabled={sign.busy}
            >
              <Icon
                name="terminal"
                size={18}
              />
              <b>{t('agents.cli')}</b>
              {mode === 'cli' && (
                <span className="tick">
                  <Icon name="check" />
                </span>
              )}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'api'}
              className={`auth-card${mode === 'api' ? ' on' : ''}`}
              disabled={!API_KEY[a] || sign.busy}
              title={API_KEY[a] ? undefined : t('agents.apiCodex')}
              onClick={() => setWant('api')}
            >
              <Icon
                name="key"
                size={18}
              />
              <b>{t('agents.api')}</b>
              {mode === 'api' && (
                <span className="tick">
                  <Icon name="check" />
                </span>
              )}
            </button>
          </div>
        )}
        {a === 'codex' && <small className="dim">{t('agents.apiCodex')}</small>}
        {mode === 'api' && API_KEY[a] ? (
          <KeyField
            name={API_KEY[a]!.secret}
            envVar={API_KEY[a]!.env}
            secrets={secrets}
            used={api}
            save={key(API_KEY[a]!.env, API_KEY[a]!.secret)}
          />
        ) : (
          <>
            <StatusLine
              id={a}
              h={h}
              st={st}
              auth={auth}
              detail={auth?.auth !== 'ok' && tool ? auth?.detail : ''}
              install={install}
              recheck={recheck}
            />
            {auth?.info && auth.info.length > 0 && <Info info={auth.info} />}
            {a === 'opencode' && (
              <div className="field-block">
                <b>{t('agents.providerKeys')}</b>
                <small className="dim">{t('agents.providerKeysNote')}</small>
                {PROVIDER_KEYS.map((v) => (
                  <KeyField
                    key={v}
                    name={`OPENCODE_${v}`}
                    envVar={v}
                    secrets={secrets}
                    used={cur.env?.[v] === ref(`OPENCODE_${v}`)}
                    save={key(v, `OPENCODE_${v}`)}
                  />
                ))}
              </div>
            )}
            <div className="row-actions">
              {a === 'codex' && host !== 'local' ? ( // a remote codex can log in with a device code too
                <span className="split">
                  {run}
                  <MenuButton
                    label={t('agents.loginMenu')}
                    items={() => [
                      {
                        label: t('menu.loginDevice'),
                        hint: loginCmd(a, undefined, true).join(' '),
                        disabled: !h.connected || !tool,
                        act: () => login(true),
                      },
                    ]}
                  >
                    <Icon
                      name="chevronDown"
                      size={12}
                    />
                  </MenuButton>
                </span>
              ) : (
                run
              )}
              {a === 'opencode' && <span className="dim small">{t('agents.opencodeLogin')}</span>}
            </div>
            {auth?.warning && <div className="banner warn">{auth.warning}</div>}
          </>
        )}
        <Err e={sign.err} />
      </Sec>
      <Usage
        usage={usage}
        a={a}
        connected={h.connected && !!tool}
        api={api}
        off={
          !h.connected ? t('usage.offline', { host }) : st && !tool ? t('agents.notInstalled', { agent: a }) : undefined
        }
      />
      <Sec
        id="defaults"
        title={t('agents.defaults')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <div className="field">
          <span>{t('settings.agents.defaultPermission')}</span>
          {/* unset is bypass: one option for both, a saved "bypass" stays until ask is picked */}
          <Seg
            name={`${a}-permission`}
            value={cur.defaultPermission === 'bypass' ? '' : (cur.defaultPermission ?? '')}
            onChange={set('defaultPermission')}
            options={[
              { value: '', label: t('chat.permDefault', { mode: t('perm.bypass') }) },
              { value: 'ask', label: t('perm.ask') },
            ]}
          />
        </div>
        <Err e={s.err} />
      </Sec>
      <details className="card adv agent-adv">
        <summary>
          <Chev />
          <b>{t('agents.advTitle')}</b>
          <Mark s={adv} />
        </summary>
        <small className="dim">{t('agents.advNote')}</small>
        <AutoField
          label={t('agents.home', { v: AGENT_HOME[a] })}
          value={cur.env?.[AGENT_HOME[a]] ?? ''}
          save={envSet(AGENT_HOME[a], homeS)}
          hint={homeS.err || undefined}
          placeholder={t('agents.homePlaceholder')}
          className="mono"
          name={`${a}-home`}
        />
        <div className="exe">
          <AutoField
            label={t('agents.executable')}
            value={cur.binary ?? ''}
            save={(v) => adv.go(() => setHost({ agents: { [a]: { binary: v || null } } }))}
            placeholder={tool?.path ?? t('settings.agents.binaryPlaceholder')}
            className="mono"
            name={`${a}-binary`}
          />
          <button
            disabled={!cur.binary}
            onClick={() => adv.go(() => setHost({ agents: { [a]: { binary: null } } }))}
          >
            {t('agents.useSystem')}
          </button>
        </div>
        {a2.base && (
          <AutoField
            label={t('agents.baseUrl', { v: a2.base })}
            value={cur.env?.[a2.base] ?? ''}
            save={envSet(a2.base)}
            placeholder="https://proxy.example.com/v1"
            className="mono"
            name={`${a}-base`}
          />
        )}
        {a2.keys.map((v) => {
          const name = `${a.toUpperCase()}_${v}`
          return (
            <KeyField
              key={v}
              name={name}
              envVar={v}
              secrets={secrets}
              used={cur.env?.[v] === ref(name)}
              save={key(v, name)}
            />
          )
        })}
        <Err e={adv.err} />
      </details>
      <details
        className="card adv"
        open={!!draft}
      >
        <summary>
          <Chev />
          <b>{t('agents.envFor', { agent: a })}</b>
          <span className="dim small">{t('agents.envNote')}</span>
          <Mark s={envSave} />
        </summary>
        <KV
          rows={envRows}
          set={setDraft}
          err={envSave.err}
          at={`host.agents.${a}.env`}
        />
        <Dirty
          on={!empty(envPatch)}
          s={envSave}
          discard={() => setDraft(null)}
          save={() =>
            envSave
              .go(() => setHost({ agents: { [a]: { env: envPatch } } }))
              .then((ok) => ok && (setDraft(null), reloadSettings()))
          }
        />
      </details>
    </>
  )
}

// A tool's sign-in: its state, the CLI's detail, Install or Update, and Refresh (hostd asks each CLI's status command
// again: versions and sign-in, no model call, no tokens).
function StatusLine({
  id,
  h,
  st,
  auth,
  detail,
  install,
  recheck,
}: {
  id: Installable
  h: HostState
  st: HostStatus | null
  auth?: AgentAuth
  detail?: string
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  recheck: () => void
}) {
  const tool = st?.tools[id]
  const dot = !st ? '' : auth?.auth === 'ok' ? 'ok' : auth?.auth === 'missing' || !tool ? 'err' : ''
  // No status (offline and never seen, or still loading): unknown, not "not installed".
  const status = !st
    ? h.connected
      ? t('common.loading')
      : t('agents.offline', { host: h.name })
    : !tool
      ? t('agents.notInstalled', { agent: id })
      : t(`agents.status.${auth?.auth ?? 'unknown'}` as MsgKey)
  return (
    <div className="status-line">
      <span className={`dot ${dot}`} />
      <span>{status}</span>
      <span className="dim small grow">{detail}</span>
      {st
        && (toInstall(id, tool) ? (
          <InstallButton
            tool={id}
            host={h.name}
            install={install}
            upgrade={!!tool}
          />
        ) : (
          <UpdateButton
            tool={id}
            host={h.name}
            x={tool}
            install={install}
          />
        ))}
      <IconButton
        icon="refresh"
        label={t('common.refresh')}
        onClick={recheck}
      />
    </div>
  )
}
const Info = ({ info }: { info: [string, string][] }) => (
  <table className="table details">
    <tbody>
      {info.map(([k, v]) => (
        <tr key={k}>
          <th scope="row">{t(`agents.info.${k}` as MsgKey)}</th>
          <td className={k === 'version' ? 'mono' : ''}>{v}</td>
        </tr>
      ))}
    </tbody>
  </table>
)

// Settings › Agents: Installed (one row per agent, and gh) and Available (not installed: Install). open: the expanded row.
export function AgentsPage({
  client,
  h,
  agent,
  setAgent,
  login,
  install,
  openFile,
  fileItems,
}: {
  client: Client
  h: HostState
  agent: Row | null
  setAgent: (a: Row | null) => void
  login: (a: LoginKind, device?: boolean) => void
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  openFile: (path: string) => void
  fileItems: (path: string) => MenuItems
}) {
  useSyncExternalStore(subscribe, getVersion)
  const host = h.name
  const { hs: got, err, setHost, reload, loading } = useHostSettings(client, h)
  const [st, stErr, recheck] = useStatus(client, host, h.connected)
  const hs = got ?? {}
  const planS = useSave(),
    styleS = useSave()
  useEffect(
    () => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && load((...x) => client.call(...x), host, a))),
    [host, h.connected, st],
  )
  useEffect(() => void (h.connected && loadUpdates(client, host)), [host, h.connected])
  const rows: Row[] = [...AGENTS, 'gh', 'typesafe']
  const installed = rows.filter((x) => x === 'typesafe' || !st || st.tools[x]),
    avail = rows.filter((x) => x !== 'typesafe' && st && !st.tools[x])
  const toggle = (x: Row) => () => setAgent(agent === x ? null : x)
  const fileOf = (a: AgentKind) => {
    const file = st?.agents[a].configFile
    return (
      file && (
        <span className="split">
          <button onClick={() => openFile(file)}>
            <Icon
              name="file"
              size={12}
            />{' '}
            {t('agents.open', { file: file.split('/').pop()! })}
          </button>
          <MenuButton
            label={t('bar.editorTip')}
            items={() => fileItems(file)}
          >
            <Icon
              name="chevronDown"
              size={12}
            />
          </MenuButton>
        </span>
      )
    )
  }
  const row = (x: Row) =>
    x === 'typesafe' ? (
      <TypeSafeRow
        key={x}
        client={client}
        h={h}
        hs={hs}
        setHost={setHost}
        open={agent === x}
        toggle={toggle(x)}
      />
    ) : x === 'gh' ? (
      <div
        key={x}
        className={`agent-row${agent === x ? ' open' : ''}`}
        data-agent={x}
      >
        <RowHead
          id={x}
          chip={chipOf(st, h.connected, st?.tools.gh, st?.gh)}
          version={st?.tools.gh?.version}
          open={agent === x}
          toggle={toggle(x)}
        />
        {agent === x && (
          <div className="agent-body">
            <GitHub
              h={h}
              st={st}
              recheck={recheck}
              login={() => login('gh')}
              install={install}
            />
          </div>
        )}
      </div>
    ) : (
      <AgentRow
        key={x}
        a={x}
        open={agent === x}
        toggle={toggle(x)}
        client={client}
        h={h}
        hs={hs}
        st={st}
        loading={loading}
        setHost={setHost}
        recheck={recheck}
        reloadSettings={reload}
        login={(device) => login(x, device)}
        install={install}
        file={fileOf(x)}
      />
    )
  return (
    <>
      <div className="agents-head">
        <b>{st ? t('agents.installed', { n: installed.length }) : t('settings.page.agents')}</b>
        <span className="grow" />
        <IconButton
          icon="refresh"
          label={t('common.refresh')}
          onClick={recheck}
        />
      </div>
      <Err e={h.connected ? err || stErr : ''} />{' '}
      {/* offline: "is disconnected", which the screen's banner says with why */}
      <Sec
        id="plan"
        title={t('settings.plan')}
        note={t('settings.planHint')}
        className="row"
        head={<Mark s={planS} />}
      >
        <Switch
          name="plan"
          aria-label={t('settings.plan')}
          checked={hs.plan ?? true}
          disabled={!got}
          onChange={(e) => planS.go(() => setHost({ plan: e.target.checked ? null : false }))}
        />
      </Sec>
      <Err e={planS.err} />
      <Sec
        id="style"
        title={t('settings.style')}
        note={t('settings.styleHint')}
        className="row"
        head={<Mark s={styleS} />}
      >
        <Seg
          name="style"
          label={t('settings.style')}
          value={hs.style ?? 'askrubberduck'}
          onChange={(v) => styleS.go(() => setHost({ style: v === 'askrubberduck' ? null : v }))}
          options={STYLES.map((v) => ({
            value: v,
            label: t(`settings.style.${v}`),
            title: t(`settings.style.${v}Hint`),
            disabled: !got,
          }))}
        />
      </Sec>
      <Err e={styleS.err} />
      <div className="agent-list">{installed.map(row)}</div>
      {avail.length > 0 && (
        <details
          className="agents-avail"
          open={!AGENTS.some((a) => st?.tools[a])}
        >
          <summary>
            <Chev />
            {t('agents.available', { n: avail.length })}
          </summary>
          <div className="agent-list">
            {avail.map(
              (x) =>
                x !== 'typesafe' && (
                  <div
                    key={x}
                    className="agent-row"
                    data-agent={x}
                  >
                    <RowHead
                      id={x}
                      chip="notInstalled"
                      action={
                        <InstallButton
                          tool={x}
                          host={host}
                          install={install}
                        />
                      }
                    />
                  </div>
                ),
            )}
          </div>
        </details>
      )}
    </>
  )
}
// An agent's row. Its usage is fetched while it is open and shared with the body; closed, it shows what is
// cached or arrives live.
function AgentRow({
  a,
  open,
  toggle,
  loading,
  ...p
}: Omit<Parameters<typeof AgentBody>[0], 'a' | 'usage'> & {
  a: AgentKind
  open: boolean
  toggle: () => void
  loading: boolean
}) {
  const { client, h, st, hs } = p
  const usage = useUsage(client, h.name, a, open && h.connected && !!st?.tools[a])
  return (
    <div
      className={`agent-row${open ? ' open' : ''}`}
      data-agent={a}
    >
      <RowHead
        id={a}
        chip={chipOf(st, h.connected, st?.tools[a], st?.agents[a])}
        version={st?.tools[a]?.version}
        model={defaultModel(peek(h.name, a), slotsFor(a)[0], hs.agents?.[a] ?? {})}
        open={open}
        toggle={toggle}
        usage={<MiniUsage u={usage[0]} />}
      />
      {open && (
        <div className="agent-body">
          {loading ? (
            <div className="dim">{t('common.loading')}</div>
          ) : (
            <AgentBody
              key={`${h.name}/${a}`}
              a={a}
              usage={usage}
              {...p}
            />
          )}
        </div>
      )}
    </div>
  )
}
// gh on the host: git over HTTPS and PRs. Its login goes like the agents' (through the host when remote).
function GitHub({
  h,
  st,
  recheck,
  login,
  install,
}: {
  h: HostState
  st: HostStatus | null
  recheck: () => void
  login: () => void
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
}) {
  const tool = st?.tools.gh,
    auth = st?.gh
  const command = loginCmd('gh', tool?.path).join(' ')
  return (
    <Sec
      id="github"
      title={t('agents.signin')}
    >
      <StatusLine
        id="gh"
        h={h}
        st={st}
        auth={auth}
        detail={tool ? auth?.detail : ''}
        install={install}
        recheck={recheck}
      />
      {auth?.info && auth.info.length > 0 && <Info info={auth.info} />}
      <div className="row-actions">
        <button
          disabled={!h.connected || !tool}
          title={t('settings.hosts.loginTip', { host: h.name, command })}
          onClick={login}
        >
          <Icon
            name="play"
            size={10}
          />{' '}
          {t('menu.login', { agent: 'GitHub' })}
        </button>
        <span className="dim small">{t('agents.ghNote')}</span>
      </div>
    </Sec>
  )
}
// TypeSafe on the host: the System One decisions API the factory's watch and decide may use (protocol.ts WATCH_MODEL), not a
// chat agent. Its key the host secret TYPESAFE_KEY; its model and base URL HostSettings.typesafe.
export function TypeSafeRow({
  client,
  h,
  hs,
  setHost,
  open,
  toggle,
}: {
  client: Client
  h: HostState
  hs: HostSettings
  setHost: (p: unknown) => Promise<unknown>
  open: boolean
  toggle: () => void
}) {
  const host = h.name,
    s = useSave(),
    sign = useSave()
  const [secrets, , reloadSecrets] = useLoad(
    () => remember(`${host}/secrets`, client.call(host, 'secret.list', {})),
    [host, h.connected],
    [host],
  )
  const set = !!secrets?.some((x) => x.name === TYPESAFE_KEY)
  const save = (value: string | null | undefined) =>
    sign.go(async () => {
      if (value) await client.call(host, 'secret.set', { name: TYPESAFE_KEY, value })
      if (value === null) await client.call(host, 'secret.delete', { name: TYPESAFE_KEY })
      await reloadSecrets()
    })
  const field = (k: 'model' | 'url', placeholder: string) => (
    <AutoField
      label={t(`agents.typesafe.${k}`)}
      value={hs.typesafe?.[k] ?? ''}
      save={(v) => s.go(() => setHost({ typesafe: { [k]: v || null } }))}
      placeholder={placeholder}
      className="mono"
      name={`typesafe-${k}`}
    />
  )
  return (
    <div
      className={`agent-row${open ? ' open' : ''}`}
      data-agent="typesafe"
    >
      <RowHead
        id="typesafe"
        chip={!h.connected ? 'offline' : !secrets ? 'unknown' : set ? 'keySet' : 'noKey'}
        model={hs.typesafe?.model ?? TYPESAFE_MODEL}
        open={open}
        toggle={toggle}
      />
      {open && (
        <div className="agent-body">
          <Sec
            id="signin"
            title={t('agents.signin')}
            head={
              <>
                <span className="grow" />
                <Mark s={sign} />
                <Mark s={s} />
              </>
            }
          >
            <KeyField
              name={TYPESAFE_KEY}
              envVar={TYPESAFE_KEY}
              secrets={secrets}
              used={set}
              save={(v) => save(v)}
            />
            {field('model', TYPESAFE_MODEL)}
            {field('url', TYPESAFE_URL)}
            <small className="dim">{t('agents.typesafe.note')}</small>
            <Err e={sign.err || s.err} />
          </Sec>
        </div>
      )}
    </div>
  )
}
