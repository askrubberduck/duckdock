/** @jsxImportSource react */
// An agent's plan usage: its meters, the context chip and the plan card (settings, report, the chat).
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { billingParts, tierText, ymd, type AccountEntry } from '../client/accounts.ts'
import { usd } from '../client/look.ts'
import { creditsText, resetText, usageNote, windowLabel } from '../client/models.ts'
import { ctxLevel, ctxPct, span, tokens, windowLevel as level, msg } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import type { AgentKind, AgentUsage, Session, UsageWindow } from '../protocol.ts'
import { Row } from './settings-kit.tsx'
import { AgentGlyph, Icon } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'
import { Confirm, IconButton } from './ui/ui.tsx'

// Usage display.
// The agent's usage, fetched on open (hostd caches 60 s) and kept live by usage notifications. The last
// reading with windows or credits seen per host/agent shows at once while the fetch runs (switching chats),
// and stays when a later fetch fails or comes back empty.
const seen = new Map<string, AgentUsage>()

const good = (u: AgentUsage) => u.windows.length > 0 || !!u.credits

export function useUsage(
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
const updatedText = (u: AgentUsage) =>
  t('usage.updated', {
    time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }),
  }) + (u.live ? ` · ${t('usage.live')}` : '')
const Updated = ({ u }: { u: AgentUsage }) => <span className="dim small">{updatedText(u)}</span>

function Meters({ u }: { u: AgentUsage }) {
  return (
    <>
      {u.windows.map((w) => (
        <div
          key={w.label}
          className={`meter-row level ${level(w)}`}
          title={w.resetsAt ? resetText(w.resetsAt) : undefined} // the context strip hides the reset column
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
          <span className="dim small meter-reset">{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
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
// in a new chat). It opens (also ⌘U) a strip over the composer, as Conductor's: Context (the bar, Compact), Usage (the
// chat's tokens and cost; none in a new chat), Limits (the plan's windows) and Auth (how the agent signs in; opens its
// settings). compact: absent while the chat is busy; refused by hostd then anyway. cost: the chat's total, where shown
// (showCost). used: the chat's tokens, cache included.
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
  report,
  cost,
  used,
}: {
  used?: number
  report?: () => void // the usage report (the Usage cell)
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
  const toAgent = () => (setOpen(false), details())
  const age = session && span(Date.now() - session.createdAt)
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
        // a strip as wide as the composer's box, right above it
        <Popover
          side="up"
          stretch
          close={() => setOpen(false)}
          className="ctx-strip"
          role="dialog"
          aria-label={t('ctx.strip')}
          anchor={(el) => (el.parentElement!.closest('.composer .box') ?? el.parentElement!).getBoundingClientRect()}
        >
          <div className="ctx-cell ctx-context">
            <Head
              label={t('ctx.title')}
              figure={pct === null ? undefined : `${pct}%`}
              level={pct === null ? '' : ctxLevel(pct)}
            />
            {c ? (
              <>
                <div className="ctx-val">
                  {tokens(c.used)}
                  <small className="dim">/ {tokens(c.window)}</small>
                  {compact ? (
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
                  )}
                </div>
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
                <div className="ctx-foot">
                  {c.compactAt
                    ? t('ctx.untilCompact', { n: tokens(Math.max(0, c.compactAt - c.used)) })
                    : t('ctx.left', { n: tokens(Math.max(0, c.window - c.used)) })}
                </div>
              </>
            ) : (
              <>
                <div className="ctx-val dim">—</div>
                <div className="ctx-foot">{t('ctx.none')}</div>
              </>
            )}
          </div>
          {session && age !== undefined && (
            <Cell
              k="usage"
              title={t('ctx.reportTip')}
              go={report && (() => (setOpen(false), report()))}
            >
              <Head
                label={t('ctx.usage')}
                note={age}
                noteTip={t('ctx.age', { d: age })}
                go={!!report}
              />
              <div
                className="ctx-val"
                title={cost === undefined ? t('ctx.tokensTip') : t('chat.costTip')}
              >
                {cost !== undefined ? usd(cost) : used === undefined ? '—' : tokens(used)}
              </div>
              <div
                className="ctx-foot"
                title={t('ctx.tokensTip')}
              >
                {cost !== undefined && used !== undefined && t('ctx.tokens', { n: tokens(used) })}
              </div>
            </Cell>
          )}
          <Cell
            k="limits"
            title={t('ctx.authTip')}
            go={toAgent}
          >
            <Head
              label={t('ctx.limitsShort')}
              figure={u?.account?.kind === 'apiKey' ? undefined : u?.account?.plan}
              go
            />
            {!u ? (
              <div className="ctx-foot">{t('common.loading')}</div>
            ) : u.account?.kind === 'apiKey' ? (
              <>
                <div className="ctx-val sans">{t('ctx.perToken')}</div>
                <div className="ctx-foot">{t('ctx.noLimits')}</div>
              </>
            ) : (
              <>
                {/* credits are a real balance, not a cost estimate: shown whatever showCost says */}
                <Meters u={u} />
                {!good(u) && <div className="ctx-foot">{usageNote(u)}</div>}
              </>
            )}
          </Cell>
          <Cell
            k="auth"
            title={t('ctx.authTip')}
            go={toAgent}
          >
            <Head
              label={t('ctx.auth')}
              go
            />
            <div className="ctx-val sans">
              <AgentGlyph agent={agent} />
              <span className="ctx-trunc">{authText(u)}</span>
            </div>
            <div className="ctx-foot ctx-trunc">{u?.account?.email ?? u?.account?.name}</div>
          </Cell>
        </Popover>
      )}
    </span>
  )
}

// A strip cell's head: its label, its key figure on the right (level: its colour), the chevron of a cell that opens
// something (shown on hover).
function Head({
  label,
  figure,
  level = '',
  note,
  noteTip,
  go,
}: {
  label: string
  figure?: string
  level?: string
  note?: string
  noteTip?: string
  go?: boolean
}) {
  return (
    <div className="ctx-head">
      <span>{label}</span>
      {figure && <b className={`key mono level ${level}`}>{figure}</b>}
      {note && (
        <span
          className="key"
          title={noteTip}
        >
          {note}
        </span>
      )}
      {go && (
        <span className="ctx-chev">
          <Icon
            name="chevronRight"
            size={12}
          />
        </span>
      )}
    </div>
  )
}

// A strip cell; go: the whole cell opens something (a button by role: it holds meters, which a button may not).
function Cell({ k, title, go, children }: { k: string; title: string; go?: () => void; children: ReactNode }) {
  return go ? (
    <div
      className={`ctx-cell ctx-${k} go`}
      role="button"
      tabIndex={0}
      title={title}
      onClick={go}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go())}
    >
      {children}
    </div>
  ) : (
    <div className={`ctx-cell ctx-${k}`}>{children}</div>
  )
}

// The Auth cell's line: a subscription by its plan, else the account's kind.
const authText = (u: AgentUsage | null) => {
  const a = u?.account
  return !a ? '—' : a.kind === 'subscription' && a.plan ? t('ctx.plan', { plan: a.plan }) : t(`ctx.kind.${a.kind}`)
}

const consoleOf = (a: AgentKind) => {
  const host = AGENT_TRAITS[a].console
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

// Settings › Agents' usage: one row. Its windows are mini meters (each window's reset in its title), its plan and credits
// its description; in their place, why there are none: offline, a key's per-token billing, an agent that reports none.
type UsageOf = ReturnType<typeof useUsage>
export function Usage({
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
  const perToken = api || u?.account?.kind === 'apiKey'
  const desc: ReactNode =
    off
    ?? (AGENT_TRAITS[a].usage === null ? (
      t('usage.none', { agent: a })
    ) : !u ? (
      t('common.loading')
    ) : AGENT_TRAITS[a].usage === 'key' && !u.credits ? (
      t('usage.byProvider') // a key agent's reading is its credits; none is no plan, not a failure
    ) : perToken ? (
      <>
        {t('usage.perToken')} {consoleOf(a)}
      </>
    ) : (
      [
        u.account?.plan && t('usage.plan', { plan: u.account.plan }),
        u.credits && creditsText(u.credits),
        !u.windows.length && (u.error || !u.credits) && usageNote(u),
      ]
        .filter(Boolean)
        .join(' · ')
    ))
  return (
    <Row
      id="usage"
      title={t('usage.title')}
      desc={desc}
    >
      <span className="usage-inline">
        {!off
          && !perToken
          && u?.windows.map((w) => (
            <span
              key={w.label}
              className="usage-win"
              title={w.resetsAt ? resetText(w.resetsAt) : undefined}
            >
              <span className="dim">{windowLabel(w.label)}</span>
              <MiniUsage u={{ ...u, windows: [w] }} />
            </span>
          ))}
        {u && !off && AGENT_TRAITS[a].usage !== null && (
          <IconButton
            icon="refresh"
            label={`${t('common.refresh')} · ${updatedText(u)}`}
            disabled={!connected}
            onClick={() => get(true)}
          />
        )}
      </span>
    </Row>
  )
}

// One host's agent reading for the accounts page (accounts.tsx), fetched on mount; renders nothing.
// onUsage: its reading and its refresh.
export function UsageReader({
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
  onUsage: (u: AgentUsage | null, get: (refresh?: boolean) => void) => void
}) {
  const [u, get] = useUsage(client, host, agent, connected)
  useEffect(() => onUsage(u, get), [u])
  return null
}

// One account on the accounts page: who, its plan and billing, the hosts logged in to it, its limits.
// onCharge: the human's next charge date ("" drops it); offered for a subscription the page knows by id.
export function AccountCard({
  e,
  refresh,
  onCharge,
}: {
  e: AccountEntry
  refresh?: () => void
  onCharge?: (date: string) => void
}) {
  const [edit, setEdit] = useState(false)
  const u = e.u,
    a = u?.account
  const meta = [a?.tier && tierText(a.tier), a?.org, a?.role, t('accounts.hosts', { hosts: e.hosts.join(', ') })]
  const bill = a?.billing && billingParts(a.billing, Date.now())
  const charge = onCharge && a?.kind === 'subscription' && a.id ? onCharge : undefined
  const set = a?.billing?.next !== undefined && !a.billing.estimated // the human's own date
  return (
    <div className="plan-card">
      <div className="plan-card-head">
        <b>{e.agent}</b>
        {a?.plan && <span className="badge">{a.plan}</span>}
        <span className="dim">{a?.name ?? a?.email ?? ''}</span>
        <span className="grow" />
        {u && <Updated u={u} />}
        {refresh && (
          <IconButton
            icon="refresh"
            label={t('common.refresh')}
            onClick={refresh}
          />
        )}
      </div>
      <div className="dim small">{meta.filter(Boolean).join(' · ')}</div>
      {u
        && (a?.kind === 'apiKey' ? (
          <p className="dim">
            {t('usage.perToken')} {consoleOf(e.agent)}
          </p>
        ) : (
          <>
            <Meters u={u} />
            {u.error && !u.windows.length && <p className="dim">{usageNote(u)}</p>}
          </>
        ))}
      {(bill || charge) && (
        <div className="plan-card-foot">
          <span className="dim">{bill?.label ?? t('accounts.charge')}</span>
          {edit && charge ? (
            <ChargeInput
              value={a?.billing?.next !== undefined ? ymd(a.billing.next) : ''}
              saved={set}
              done={(d) => (setEdit(false), d !== undefined && charge(d))}
            />
          ) : (
            <>
              <span>{bill?.date ?? '—'}</span>
              {a?.billing?.estimated && (
                <span
                  className="badge"
                  title={t('accounts.estimate')}
                >
                  {t('accounts.estimateTag')}
                </span>
              )}
            </>
          )}
          <span className="grow" />
          {charge && !edit && (
            <>
              {set && (
                <button
                  type="button"
                  className="link dim"
                  onClick={() => charge('')}
                >
                  {t('accounts.reset')}
                </button>
              )}
              <button
                type="button"
                className="link"
                onClick={() => setEdit(true)}
              >
                {t('accounts.edit')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// The charge date in place, from the current one: Enter or leaving it saves it (a saved date: only a change), Esc
// cancels (done(undefined)).
function ChargeInput({ value, saved, done }: { value: string; saved: boolean; done: (d?: string) => void }) {
  const off = useRef(false) // closed already: a blur after Enter or Esc saves nothing
  const end = (d?: string) => void (off.current || ((off.current = true), done(d)))
  return (
    <input
      type="date"
      autoFocus
      aria-label={t('accounts.charge')}
      defaultValue={value}
      onKeyDown={(x) => {
        if (x.key === 'Escape') end()
        if (x.key === 'Enter') x.currentTarget.blur()
      }}
      onBlur={(x) => {
        const d = x.currentTarget.value
        end(d && !(saved && d === value) ? d : undefined)
      }}
    />
  )
}

// The row's usage: its fullest plan window.
export function MiniUsage({ u }: { u: AgentUsage | null }) {
  const w = u?.windows.reduce<UsageWindow | null>(
    (x, y) => ((y.usedPercent ?? -1) > (x?.usedPercent ?? -1) ? y : x),
    null,
  )
  if (!w) return null
  const p = w.usedPercent
  return (
    <span
      className={`mini-meter level ${level(w)}`}
      title={`${windowLabel(w.label)} ${p ?? '?'}%`}
    >
      <span
        className="meter"
        role="meter"
        aria-label={windowLabel(w.label)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={p ?? undefined}
      >
        <span style={{ width: `${Math.min(100, p ?? 0)}%` }} />
      </span>
      <span className="meter-pct mono">{p == null ? '?' : `${p}%`}</span>
    </span>
  )
}
