/** @jsxImportSource react */
// An agent's plan usage: its meters, the context chip and the plan card (settings, report, the chat).
import { useEffect, useRef, useState } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { billingParts, tierText, ymd, type AccountEntry } from '../client/accounts.ts'
import { usd } from '../client/look.ts'
import { creditsText, resetText, usageNote, windowLabel } from '../client/models.ts'
import { ctxLevel, ctxPct, span, tokens, windowLevel as level, msg } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import type { AgentKind, AgentUsage, Session, UsageWindow } from '../protocol.ts'
import { Sec } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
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

// agy has no usage API; opencode none without an OpenRouter key
const noUsage = (a: AgentKind, u: AgentUsage | null) =>
  AGENT_TRAITS[a].usage === null || (AGENT_TRAITS[a].usage === 'key' && (!u || (!!u.error && !u.credits)))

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
