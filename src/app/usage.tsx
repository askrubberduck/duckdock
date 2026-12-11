/** @jsxImportSource react */
// An agent's plan usage: its meters, the context chip and the plan card (settings, report, the chat).
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { billingParts, tierText, ymd, type AccountEntry } from '../client/accounts.ts'
import { useElapsed } from '../client/clock.ts'
import { goodUsage } from '../client/host-domain.ts'
import { AGENT_NAME, clock, ctxHint, usd } from '../client/look.ts'
import {
  BAR_TICKS,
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
import { CTX_AT, ctxLevel, ctxPct, tokens, windowLevel as level } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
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
          <span className="meter-reset dim small">{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
          <span className="meter-under dim small">{paceText(w)}</span>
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
          <span className="meter-under dim small">{creditsText(c)}</span>
        </div>
      )}
    </>
  )
}

// The composer's context ring: how full the chat's context window is (hollow before the agent reported it, and
// in a new chat). It opens (also ⌘U) a strip over the composer: Context (its percent, tokens, gauge and Compact),
// Usage (the chat's cost or tokens; none in a new chat; opens the report) and Limits (the plan's 5-hour and week
// windows; opens the agent's settings). Each cell's figure shows; the rest is its hint. compact: absent while the chat
// is busy; refused by hostd then anyway. cost: the chat's total, where shown (showCost). used: the chat's tokens,
// cache included.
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
  const [u, get] = useUsage(client, host, agent, true)
  useEffect(() => void (open && get()), [open]) // a key's spend, current when the strip opens
  const c = session?.context
  const pct = c ? ctxPct(c) : null
  const tip = pct === null ? t('ctx.tipNone', { agent, host }) : t('ctx.tip', { pct })
  const R = 6,
    L = 2 * Math.PI * R
  const toAgent = () => (setOpen(false), details())
  // A title, not a component: Elapsed's format and ticker, in whole seconds, while the strip is open.
  const age = useElapsed(open ? session?.createdAt : undefined, undefined, true)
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
          <div
            className="ctx-cell ctx-context"
            title={ctxHint(c)}
          >
            <div className="ctx-head">
              <span>{t('ctx.title')}</span>
              {c
                && (compact ? (
                  <Confirm
                    icon="shrink"
                    label={t('ctx.compact')}
                    act={compact}
                  />
                ) : (
                  <IconButton
                    icon="shrink"
                    label={t('ctx.busy')}
                    disabled
                  />
                ))}
            </div>
            {c ? (
              <>
                <div className={`ctx-row level ${ctxLevel(pct!)}`}>
                  <Gauge
                    pct={pct}
                    label={`${t('ctx.title')} · ${ctxHint(c)}`}
                    n={BAR_TICKS}
                    at={CTX_AT}
                    mark={c.compactAt && c.compactAt < c.window ? c.compactAt / c.window : undefined}
                    markTip={c.compactAt ? t('ctx.compactAt', { n: tokens(c.compactAt) }) : undefined}
                  />
                  <Lcd pct={pct} />
                </div>
                <span className="ctx-tok">
                  <Icon
                    name="binary"
                    size={12}
                  />
                  {tokens(c.used)}
                  <span className="dim"> / {tokens(c.window)}</span>
                </span>
              </>
            ) : (
              <div className="ctx-val dim">—</div>
            )}
          </div>
          {session && (
            <Cell
              k="usage"
              title={`${t('ctx.age', { d: age })} · ${t('ctx.reportTip')}`}
              go={report && (() => (setOpen(false), report()))}
            >
              <div className="ctx-head">
                <span>{t('ctx.usage')}</span>
              </div>
              <div className="ctx-val">{cost !== undefined ? usd(cost) : used === undefined ? '—' : tokens(used)}</div>
              {cost !== undefined && used !== undefined && (
                <span
                  className="ctx-tok dim"
                  title={t('ctx.tokensTip')}
                >
                  <Icon
                    name="binary"
                    size={12}
                  />
                  {tokens(used)}
                </span>
              )}
            </Cell>
          )}
          <Cell
            k="limits"
            title={limitsTip(u)}
            go={toAgent}
          >
            <div className="ctx-head">
              <span>{t('ctx.limitsShort')}</span>
              {u?.account?.kind === 'apiKey'
                ? u.spent && <span className="dim">{t('ctx.perToken')}</span>
                : u?.account?.plan && <span className="dim small">{u.account.plan}</span>}
            </div>
            {!u ? (
              <div className="dim small">{t('common.loading')}</div>
            ) : u.account?.kind === 'apiKey' ? (
              u.spent ? (
                <>
                  <div
                    className="ctx-val"
                    title={t('ctx.spentTip')}
                  >
                    {spentText(u.spent).month}
                  </div>
                  <div className="dim small">{spentText(u.spent).foot}</div>
                </>
              ) : (
                <div className="dim small">{t('ctx.perToken')}</div>
              )
            ) : (
              <>
                {primaryWindows(u.windows).map((w) => (
                  <div
                    key={w.label}
                    className={`ctx-lim level ${level(w)}`}
                  >
                    <span>{windowLabel(w.label)}</span>
                    <WindowGauge w={w} />
                    <Lcd pct={w.usedPercent} />
                    {w.resetsAt && <span className="ctx-lim-reset dim small mono">{resetText(w.resetsAt)}</span>}
                  </div>
                ))}
                {!goodUsage(u) && <div className="dim small">{usageNote(u)}</div>}
              </>
            )}
          </Cell>
        </Popover>
      )}
    </span>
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
    <div
      className={`ctx-cell ctx-${k}`}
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
        {toAccounts && (
          <button
            type="button"
            className="link"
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
      <div className="plan-card-head">
        <b>{AGENT_NAME[e.agent]}</b>
        {a?.plan && <span className="badge">{a.plan}</span>}
        <span className="dim trunc">{a?.name ?? a?.email ?? ''}</span>
        <span className="grow" />
        {refresh && (
          <IconButton
            icon="refresh"
            label={t('common.refresh')}
            onClick={refresh}
          />
        )}
      </div>
      <div className="dim small">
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
          <p className="dim">
            {e.spent && `${spentText(e.spent).line} · `}
            {t('usage.perToken')} {consoleOf(e.agent, e.hosts[0])}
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
function MiniUsage({ u }: { u: AgentUsage | null }) {
  const w = u?.windows.reduce<UsageWindow | null>(
    (x, y) => ((y.usedPercent ?? -1) > (x?.usedPercent ?? -1) ? y : x),
    null,
  )
  if (!w) return null
  return (
    <span
      className={`mini-meter level ${level(w)}`}
      title={`${windowLabel(w.label)} ${w.usedPercent ?? '?'}%`}
    >
      <WindowGauge w={w} />
      <Lcd pct={w.usedPercent} />
    </span>
  )
}
