/** @jsxImportSource react */
// An agent's plan usage: its meters, the context chip and the plan card (settings, report, the chat).
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { billingParts, tierText, ymd, type AccountEntry } from '../client/accounts.ts'
import { useElapsed } from '../client/clock.ts'
import { goodUsage } from '../client/host-domain.ts'
import { AGENT_NAME, clock, ctxHint, usd } from '../client/look.ts'
import {
  creditsText,
  paceText,
  primaryWindows,
  spentText,
  resetText,
  usageNote,
  windowLabel,
  windowPace,
  windowTicks,
} from '../client/models.ts'
import { loadUsage, useDomainValue, useUp } from '../client/scope.ts'
import { ctxLevel, ctxPct, span, tokens, windowLevel as level } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import type { AgentKind, AgentUsage, Session, UsageWindow } from '../protocol.ts'
import { Link } from './markdown.tsx'
import { Row } from './settings-kit.tsx'
import { Gauge, Lcd } from './ui/gauge.tsx'
import { Icon } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'
import { Confirm, IconButton } from './ui/ui.tsx'

// Usage display.
// The agent's usage from the hosts domain, read on open (hostd caches 60 s) and kept live by usage notifications
// (client/store.ts); the domain keeps the last good reading of the same account while a later one is empty or failed.
export function useUsage(
  client: Client,
  host: string,
  agent: AgentKind,
  on: boolean,
): [AgentUsage | null, (refresh?: boolean) => void] {
  const up = useUp(host)
  useEffect(() => void (on && loadUsage(client.call, host, agent)), [host, agent, on, up])
  const u = useDomainValue('hosts', (s) => s.by[host]?.usage[agent] ?? null)
  return [u, (refresh = false) => void loadUsage(client.call, host, agent, refresh)]
}

// When the usage was read; live: usage notifications keep it current.
const updatedText = (u: AgentUsage) =>
  t('usage.updated', {
    time: clock(u.fetchedAt),
  }) + (u.live ? ` · ${t('usage.live')}` : '')

// A window's gauge: 3 ticks an hour or 2 a day; its accent tick where the window's time is now.
function WindowGauge({ w }: { w: UsageWindow }) {
  const pace = windowPace(w)
  return (
    <Gauge
      pct={w.usedPercent}
      label={windowLabel(w.label)}
      n={windowTicks(w.label)}
      mark={pace}
      markTip={pace === null ? undefined : t('usage.passedShare', { n: Math.round(pace * 100) })}
    />
  )
}

// The accounts card's limits: a row a window (name, gauge, percent, reset), its pace under the gauge; then the credits.
function Meters({ u }: { u: AgentUsage }) {
  const c = u.credits
  const pct = c && c.used !== undefined && c.limit ? (c.used / c.limit) * 100 : null
  return (
    <>
      {u.windows.map((w) => (
        <div
          key={w.label}
          className={`meter-row level ${level(w)}`}
        >
          <span className="meter-label">{windowLabel(w.label)}</span>
          <WindowGauge w={w} />
          <Lcd pct={w.usedPercent} />
          <span className="meter-reset muted">{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
          <span className="meter-under muted">{paceText(w)}</span>
        </div>
      ))}
      {c && (
        <div
          className={`meter-row meter-credits level ${pct === null ? '' : level({ label: '', usedPercent: pct, resetsAt: null })}`}
        >
          <span className="meter-label">{t('usage.credits')}</span>
          {pct !== null ? (
            <Gauge
              pct={pct}
              label={t('usage.credits')}
              className="thin"
            />
          ) : (
            <span />
          )}
          <span className="meter-under muted">{creditsText(c)}</span>
        </div>
      )}
    </>
  )
}

// The dock's context ring: how full the chat's context window is (hollow before the agent reported it, and in a new
// chat). It opens (also ⌘U) a popover over it: Context (percent, tokens, a bar with the auto-compact tick, Compact),
// Limits (each plan window: use, pace, reset, a bar with the window's passed time; a key's spend instead; opens the
// agent's settings) and the chat's usage (cost or tokens; none in a new chat; opens the report). compact: absent while
// the chat is busy; refused by hostd then anyway. cost: the chat's total, where shown (showCost). used: the chat's
// tokens, cache included.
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
  report?: () => void // the usage report (the usage row)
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
  const [u, get] = useUsage(client, host, agent, true)
  useEffect(() => void (open && get()), [open]) // a key's spend, current when the popover opens
  const c = session?.context
  const pct = c ? ctxPct(c) : null
  const tip = pct === null ? t('ctx.tipNone', { agent, host }) : t('ctx.tip', { pct })
  const R = 6,
    L = 2 * Math.PI * R
  const toAgent = () => (setOpen(false), details())
  // A title, not a component: Elapsed's format and ticker, in whole seconds, while the popover is open.
  const age = useElapsed(open ? session?.createdAt : undefined, undefined, true)
  const lvl = pct === null ? '' : ctxLevel(pct)
  return (
    <span className="ctx-wrap">
      <button
        type="button"
        className={`ctx-ring-btn${lvl ? ` ${lvl}` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={tip}
        title={`${tip} (${keyHint})`}
        onClick={() => setOpen(!open)}
      >
        <svg
          className="ring"
          viewBox="0 0 16 16"
          aria-hidden="true"
        >
          <circle
            cx="8"
            cy="8"
            r={R}
            className="ring-track"
          />
          {pct !== null && (
            <circle
              cx="8"
              cy="8"
              r={R}
              className="ring-fill"
              strokeDasharray={`${(L * Math.max(pct, 2)) / 100} ${L}`}
            />
          )}
        </svg>
      </button>
      {open && (
        <Popover
          side="up"
          close={() => setOpen(false)}
          className="ctx-pop"
          role="dialog"
          aria-label={t('ctx.strip')}
          anchor={(el) => {
            const r = el.parentElement!.getBoundingClientRect() // its right edge at the ring's, as the design
            return new DOMRect(r.right - el.offsetWidth, r.top, el.offsetWidth, r.height)
          }}
        >
          <div
            className="ctx-sec"
            title={ctxHint(c)}
          >
            <div className="ctx-row">
              <b>{t('ctx.title')}</b>
              <span className="mono">{c ? `${pct}% · ${tokens(c.used)} / ${tokens(c.window)}` : '—'}</span>
            </div>
            {c && (
              <>
                <PaceBar
                  pct={pct!}
                  lvl={lvl}
                  tick={c.compactAt && c.compactAt < c.window ? c.compactAt / c.window : null}
                  tip={c.compactAt ? t('ctx.compactAt', { n: tokens(c.compactAt) }) : undefined}
                />
                <div className="ctx-foot">
                  {compact ? (
                    <Confirm
                      label={t('ctx.compact')}
                      act={compact}
                    />
                  ) : (
                    <button
                      className="btn sm"
                      disabled
                      title={t('ctx.busy')}
                    >
                      {t('ctx.compact')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          <Sec
            title={limitsTip(u)}
            go={toAgent}
          >
            <div className="ctx-row">
              <b>{u?.account?.kind === 'apiKey' ? t('ctx.usage') : t('ctx.limitsShort')}</b>
              <span className="meta">{u?.account?.kind === 'apiKey' ? t('ctx.perToken') : u?.account?.plan}</span>
            </div>
            {!u ? (
              <span className="meta">{t('common.loading')}</span>
            ) : u.account?.kind === 'apiKey' ? (
              u.spent && (
                <div
                  className="ctx-row"
                  title={t('ctx.spentTip')}
                >
                  <span className="muted">{spentText(u.spent).foot}</span>
                  <span className="mono strong">{spentText(u.spent).month}</span>
                </div>
              )
            ) : (
              <>
                {primaryWindows(u.windows).map((w) => {
                  const p = windowPace(w),
                    l = level(w)
                  return (
                    <div
                      key={w.label}
                      className="pace-row"
                    >
                      <div className="pace-head">
                        <span title={paceText(w)}>
                          <span className="mono strong">{windowLabel(w.label, true)}</span>{' '}
                          <span className={`mono${l ? ` ${l}` : ''}`}>{w.usedPercent ?? '?'}%</span>{' '}
                          <PaceWord
                            w={w}
                            p={p}
                          />
                        </span>
                        {w.resetsAt && (
                          <span
                            className="meta"
                            title={resetText(w.resetsAt)}
                          >
                            {resetShort(w.resetsAt)}
                          </span>
                        )}
                      </div>
                      <PaceBar
                        pct={w.usedPercent ?? 0}
                        lvl={l}
                        tick={p}
                        tip={p === null ? undefined : t('usage.passedShare', { n: Math.round(p * 100) })}
                      />
                    </div>
                  )
                })}
                {!goodUsage(u) && <span className="meta">{usageNote(u)}</span>}
              </>
            )}
          </Sec>
          {session && (
            <Sec
              title={`${t('ctx.age', { d: age })} · ${t('ctx.reportTip')}`}
              go={report && (() => (setOpen(false), report()))}
            >
              <div className="ctx-row start">
                <span
                  className="att-ic"
                  title={t('ctx.tokensTip')}
                >
                  <Icon
                    name="binary"
                    size={12}
                  />
                </span>
                <span className="mono muted grow">{used === undefined ? '—' : tokens(used)}</span>
                {cost !== undefined && <span className="mono strong">{usd(cost)}</span>}
              </div>
            </Sec>
          )}
        </Popover>
      )}
    </span>
  )
}

// The popover's short pace (the design's): "+25%" in --warn where the use is ahead of the window's time, else "in pace";
// the long words (paceText) on hover.
function PaceWord({ w, p }: { w: UsageWindow; p: number | null }) {
  if (w.status === 'rejected' || (w.usedPercent ?? 0) >= 100) return <span className="err">{t('usage.exhausted')}</span>
  if (p === null) return null
  const ahead = Math.round((w.usedPercent ?? 0) - p * 100)
  return ahead > 0 ? <span className="warn">{`+${ahead}%`}</span> : <span className="muted">{t('ctx.inPace')}</span>
}
// When a window resets, short: "2h5m" under a day, else "Thu 14:00".
const resetShort = (at: number) => {
  const d = at - Date.now()
  return d < 0
    ? t('usage.resetsPast')
    : d < 86_400_000
      ? span(d)
      : new Date(at).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

// A pace bar: the fill is the use; the tick (0..1) where the window's time, or the auto-compact, is.
const PaceBar = ({ pct, lvl, tick, tip }: { pct: number; lvl: string; tick?: number | null; tip?: string }) => (
  <div className="pace-bar">
    <div
      className={`pace-fill${lvl ? ` ${lvl}` : ''}`}
      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
    />
    {tick != null && (
      <div
        className="pace-tick"
        style={{ left: `${tick * 100}%` }}
        title={tip}
      />
    )}
  </div>
)

// A popover section; go: the whole section opens something (a button by role: it holds bars, which a button may not).
function Sec({ title, go, children }: { title: string; go?: () => void; children: ReactNode }) {
  return go ? (
    <div
      className="ctx-sec go"
      role="button"
      tabIndex={0}
      title={title}
      onClick={go}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go())}
    >
      {children}
    </div>
  ) : (
    <div
      className="ctx-sec"
      title={title}
    >
      {children}
    </div>
  )
}
// The limits cell's hint: the account, each shown window's reset, and the windows the cell leaves out (a model's week).
const limitsTip = (u: AgentUsage | null) => {
  const shown = u ? primaryWindows(u.windows) : []
  return [
    [u?.account?.plan, u?.account?.email ?? u?.account?.name].filter(Boolean).join(' · '),
    ...(u?.windows ?? []).map((w) =>
      shown.includes(w)
        ? w.resetsAt && `${windowLabel(w.label)}: ${resetText(w.resetsAt)}`
        : `${windowLabel(w.label)}: ${w.usedPercent ?? '?'}%`,
    ),
    u?.credits && creditsText(u.credits),
    t('ctx.authTip'),
  ]
    .filter(Boolean)
    .join('\n')
}

// An agent's console: a host link, through the host whose account it is.
const consoleOf = (a: AgentKind, host: string | undefined) => {
  const site = AGENT_TRAITS[a].console
  return (
    <Link
      href={`https://${site}`}
      kind="host"
      host={host}
    >
      {site}
    </Link>
  )
}

// Settings › Agents' usage: one row. Its windows are mini meters (each window's reset in its title), its plan and credits
// its description; in their place, why there are none: offline, a key's per-token billing, an agent that reports none.
type UsageOf = ReturnType<typeof useUsage>
export function Usage({
  usage: [u, get],
  host,
  a,
  connected,
  off,
  api,
  toAccounts,
}: {
  usage: UsageOf
  host: string
  a: AgentKind
  connected: boolean
  off?: string
  api: boolean
  toAccounts?: () => void
}) {
  const perToken = api || u?.account?.kind === 'apiKey'
  const desc: ReactNode =
    off
    ?? (AGENT_TRAITS[a].usage === null ? (
      t('usage.none', { agent: AGENT_NAME[a] })
    ) : !u ? (
      t('common.loading')
    ) : AGENT_TRAITS[a].usage === 'key' && !u.credits ? (
      // a key agent's reading is its credits; none is no plan, not a failure
      [u.spent && spentText(u.spent).line, t('usage.byProvider')].filter(Boolean).join(' · ')
    ) : perToken ? (
      <>
        {u.spent && `${spentText(u.spent).line} · `}
        {t('usage.perToken')} {consoleOf(a, host)}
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
      <span className="hrow gap-4 flex-wrap">
        {!off
          && !perToken
          && u?.windows.map((w) => (
            <span
              key={w.label}
              className="hstack gap-2 flex-none"
              title={w.resetsAt ? resetText(w.resetsAt) : undefined}
            >
              <span className="muted">{windowLabel(w.label)}</span>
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
        {toAccounts && (
          <button
            type="button"
            className="link flex-none"
            onClick={toAccounts}
          >
            {t('usage.tab.accounts')}
          </button>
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
// toHost: a host's agent settings; onCharge: the human's next charge date ("" drops it); offered for a subscription the page knows by id.
export function AccountCard({
  e,
  refresh,
  toHost,
  onCharge,
}: {
  e: AccountEntry
  refresh?: () => void
  toHost: (host: string) => void
  onCharge?: (date: string) => void
}) {
  const [edit, setEdit] = useState(false)
  const u = e.u,
    a = u?.account
  const who = [a?.tier && tierText(a.tier), a?.org, a?.role].filter(Boolean).join(' · ')
  const [before, after] = t('accounts.hosts', { hosts: '\0' }).split('\0')
  const bill = a?.billing && billingParts(a.billing, Date.now())
  const charge = onCharge && a?.kind === 'subscription' && a.id ? onCharge : undefined
  const set = a?.billing?.next !== undefined && !a.billing.estimated // the human's own date
  return (
    <div className="card plan-card">
      <div className="hrow gap-2">
        <b>{AGENT_NAME[e.agent]}</b>
        {a?.plan && <span className="badge">{a.plan}</span>}
        <span className="muted trunc">{a?.name ?? a?.email ?? ''}</span>
        <span className="grow" />
        {refresh && (
          <IconButton
            icon="refresh"
            label={t('common.refresh')}
            onClick={refresh}
          />
        )}
      </div>
      <div className="muted">
        {who && `${who} · `}
        {before}
        {e.hosts.map((h, i) => (
          <Fragment key={h}>
            {i > 0 && ', '}
            <button
              type="button"
              className="link mono"
              title={t('accounts.toAgent', { agent: AGENT_NAME[e.agent], host: h })}
              onClick={() => toHost(h)}
            >
              {h}
            </button>
          </Fragment>
        ))}
        {after}
        {u && ` · ${updatedText(u)}`}
      </div>
      {u
        && (a?.kind === 'apiKey' ? (
          <p className="muted">
            {e.spent && `${spentText(e.spent).line} · `}
            {t('usage.perToken')} {consoleOf(e.agent, e.hosts[0])}
          </p>
        ) : (
          <>
            <Meters u={u} />
            {u.error && !u.windows.length && <p className="muted">{usageNote(u)}</p>}
          </>
        ))}
      {(bill || charge) && (
        <div className="hrow gap-2 plan-card-foot">
          <span className="muted">{bill?.label ?? t('accounts.charge')}</span>
          {edit && charge ? (
            <ChargeInput
              value={a?.billing?.next !== undefined ? ymd(a.billing.next) : ''}
              saved={set}
              done={(d) => (setEdit(false), d !== undefined && charge(d))}
            />
          ) : (
            <>
              <span className="mono">{bill?.date ?? '—'}</span>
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
                  className="link muted"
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
      className="input"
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
function MiniUsage({ u }: { u: AgentUsage | null }) {
  const w = u?.windows.reduce<UsageWindow | null>(
    (x, y) => ((y.usedPercent ?? -1) > (x?.usedPercent ?? -1) ? y : x),
    null,
  )
  if (!w) return null
  return (
    <span
      className={`hstack gap-2 level ${level(w)}`}
      title={`${windowLabel(w.label)} ${w.usedPercent ?? '?'}%`}
    >
      <WindowGauge w={w} />
      <Lcd pct={w.usedPercent} />
    </span>
  )
}
