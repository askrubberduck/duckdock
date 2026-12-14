/** @jsxImportSource react */
// The Usage page's Accounts and limits tab: every agent account seen from every connected host, once each, grouped by
// agent, with its limits and billing; the accounts the human hid go to a folded section at the end.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import {
  accountsOf,
  billingParts,
  hideable,
  setCharge,
  setHidden,
  tierText,
  ymd,
  type AccountEntry,
  type Reading,
} from '../client/accounts.ts'
import { AGENT_NAME, usd } from '../client/look.ts'
import { creditsText, paceState, paceText, resetText, usageNote, windowLabel, windowPace } from '../client/models.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type UsageWindow } from '../protocol.ts'
import { UsageBar } from './report.tsx'
import { IconButton } from './ui/ui.tsx'
import { consoleOf, updatedText, UsageReader } from './usage.tsx'

// A reading worth a row: a known account, or limits read without one.
const shown = (r: Reading) => !!r.u && (!!r.u.account?.id || r.u.windows.length > 0 || !!r.u.credits)
// The page waits for every host's first answer, then draws once; a host that keeps silent this long waits no more.
const FIRST_WAIT_MS = 5000

export function Accounts({
  client,
  close,
  nav,
  toHost,
}: {
  client: Client
  close: () => void
  nav?: ReactNode
  toHost: (agent: AgentKind, host: string) => void
}) {
  const [rs, setRs] = useState<Record<string, Reading>>({})
  const gets = useRef(new Map<string, (refresh?: boolean) => void>())
  const hosts = client.hosts()
  const on = new Set(hosts.filter((h) => h.connected).map((h) => h.name))
  const readings = Object.values(rs).filter((r) => on.has(r.host)) // an offline host's kept reading: not its spend
  const entries = accountsOf(readings.filter(shown))
  const offline = hosts.filter((h) => !h.connected).map((h) => h.name)
  const none = readings.filter((r) => r.u && !shown(r))
  const loading = hosts.some((h) => h.connected && AGENTS.some((a) => !rs[`${h.name}/${a}`]?.u))
  // Drawn once all first answers are in (or the wait ran out), then kept: a refresh writes into the same rows.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!loading) return setReady(true)
    const tm = setTimeout(() => setReady(true), FIRST_WAIT_MS)
    return () => clearTimeout(tm)
  }, [loading])
  const refresh = (agent: string, on: string[]) => on.forEach((h) => gets.current.get(`${h}/${agent}`)?.(true))
  const row = (e: AccountEntry) => (
    <AccountRow
      key={e.key}
      e={e}
      toHost={(h) => toHost(e.agent, h)}
      onCharge={(d) => void setCharge(client, e.key, d).then(() => refresh(e.agent, e.hosts))}
      onHide={
        hideable(e) ? (hide) => void setHidden(client, e.key, hide).then(() => refresh(e.agent, e.hosts)) : undefined
      }
    />
  )
  const groups = (es: AccountEntry[]) =>
    AGENTS.flatMap((a) => {
      const xs = es.filter((e) => e.agent === a)
      return xs.length
        ? [
            <div
              key={a}
              className="acc-group"
            >
              <h2 className="acc-gh">
                {AGENT_NAME[a]}
                {xs.length > 1 && <span className="muted">{xs.length}</span>}
              </h2>
              {xs.map(row)}
            </div>,
          ]
        : []
    })
  const hidden = entries.filter((e) => e.hidden)
  const notes = [
    offline.length > 0 && t('accounts.offline', { hosts: offline.join(', ') }),
    none.length > 0 && t('accounts.none', { list: none.map((r) => `${AGENT_NAME[r.agent]} (${r.host})`).join(', ') }),
  ].filter(Boolean)
  return (
    <section
      className="work report"
      aria-label={t('usage.tab.accounts')}
    >
      <UsageBar
        nav={nav}
        title={t('usage.tab.accounts')}
        close={close}
      >
        <IconButton
          icon="refresh"
          label={t('common.refresh')}
          onClick={() => gets.current.forEach((g) => g(true))}
        />
      </UsageBar>
      <div className="report-body accounts">
        {hosts.flatMap((h) =>
          AGENTS.map((a) => (
            <UsageReader
              key={`${h.name}/${a}`}
              client={client}
              host={h.name}
              agent={a}
              connected={h.connected}
              onUsage={(u, get) => {
                gets.current.set(`${h.name}/${a}`, get)
                setRs((m) => ({ ...m, [`${h.name}/${a}`]: { host: h.name, agent: a, u } }))
              }}
            />
          )),
        )}
        <p
          className="acc-notes muted trunc"
          title={notes.join('\n') || undefined}
        >
          {ready && notes.join(' · ')}
        </p>
        {!ready ? (
          <p className="muted">{t('common.loading')}</p>
        ) : !entries.length ? (
          <p className="muted">{t('accounts.empty')}</p>
        ) : (
          <>
            {groups(entries.filter((e) => !e.hidden))}
            {hidden.length > 0 && (
              <details className="acc-hidden">
                <summary>{t('accounts.hidden', { n: hidden.length })}</summary>
                {groups(hidden)}
              </details>
            )}
          </>
        )}
      </div>
    </section>
  )
}

// One account: who and its plan (hide or show), its hosts and read time, a row a limit window (name, bar, percent,
// reset; the pace under the bar), its credits or a key's spend, then its billing. Every account shares one grid, so
// the columns line up down the page; a window's pace line is always there, so a late one moves nothing.
// toHost: a host's agent settings; onCharge: the human's next charge date ("" drops it), offered for a subscription
// the page knows by id; onHide: hide it (true) or show it again.
export function AccountRow({
  e,
  toHost,
  onCharge,
  onHide,
}: {
  e: AccountEntry
  toHost: (host: string) => void
  onCharge?: (date: string) => void
  onHide?: (hide: boolean) => void
}) {
  const u = e.u,
    a = u?.account
  const who = a?.name ?? a?.email ?? a?.plan ?? AGENT_NAME[e.agent]
  const facts = [a?.tier && tierText(a.tier), a?.org, a?.role].filter(Boolean).join(' · ')
  const [first, ...more] = e.hosts
  return (
    <div className="acc">
      <div className="acc-id">
        <b className="trunc">{who}</b>
        {a?.plan && a.plan !== who && (
          <span
            className="muted"
            title={facts || undefined}
          >
            {a.plan}
          </span>
        )}
        {onHide && (
          <button
            type="button"
            className="btn ghost sm acc-act"
            onClick={() => onHide(!e.hidden)}
          >
            {t(e.hidden ? 'accounts.show' : 'accounts.hide')}
          </button>
        )}
      </div>
      <div className="acc-who muted">
        {first && (
          <button
            type="button"
            className="link mono"
            title={t('accounts.toAgent', { agent: AGENT_NAME[e.agent], host: first })}
            onClick={() => toHost(first)}
          >
            {first}
          </button>
        )}
        {more.length > 0 && <span title={more.join(', ')}>{`+${more.length}`}</span>}
        {u && <span className="acc-read">{updatedText(u)}</span>}
      </div>
      {u && <Limits e={e} />}
      <Billing
        e={e}
        onCharge={onCharge}
      />
    </div>
  )
}

// The account's limit rows: a window each, its credits; a key's spend instead; else why there are none.
function Limits({ e }: { e: AccountEntry }) {
  const u = e.u!,
    a = u.account
  if (a?.kind === 'apiKey')
    return (
      <>
        {e.spent && (
          <div className="acc-win">
            <Name text={t('ctx.spent30')} />
            <span />
            <span />
            <span className="acc-rs acc-fig">{usd(e.spent.month)}</span>
            <span className="acc-pace">
              {[t('ctx.spent24', { n: usd(e.spent.day) }), e.spent.unpriced && t('report.unpriced')]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        )}
        <p className="acc-none">
          {t('usage.perToken')} {consoleOf(e.agent, e.hosts[0])}
        </p>
      </>
    )
  const c = u.credits
  const cpct = c && c.used !== undefined && c.limit ? (c.used / c.limit) * 100 : null
  if (!u.windows.length && !c)
    return (
      <p className="acc-none">
        {AGENT_TRAITS[e.agent].usage === null ? t('usage.none', { agent: AGENT_NAME[e.agent] }) : usageNote(u)}
      </p>
    )
  return (
    <>
      {u.windows.map((w) => (
        <Window
          key={w.label}
          w={w}
        />
      ))}
      {c && (
        <div className={`acc-win${cpct !== null && cpct >= 100 ? ' err' : ''}`}>
          <Name text={t('usage.credits')} />
          {cpct === null ? (
            <span />
          ) : (
            <Bar
              pct={cpct}
              label={t('usage.credits')}
            />
          )}
          <span className="acc-pct">{cpct === null ? '' : `${Math.round(cpct)}%`}</span>
          <span className="acc-rs" />
          <span className="acc-pace trunc">{creditsText(c)}</span>
        </div>
      )}
    </>
  )
}

// A row's name in the label column, cut to one line.
const Name = ({ text }: { text: string }) => (
  <span
    className="trunc"
    title={text}
  >
    {text}
  </span>
)

// A window: name, bar (its hairline where the window's time is), percent, reset; the pace under the bar. Red only
// when spent; a use ahead of the time colours its words, not the bar.
function Window({ w }: { w: UsageWindow }) {
  const st = paceState(w)
  return (
    <div className={`acc-win${st === 'done' ? ' err' : st === 'ahead' ? ' fast' : ''}`}>
      <Name text={windowLabel(w.label)} />
      <Bar
        pct={w.usedPercent ?? 0}
        at={windowPace(w)}
        label={windowLabel(w.label)}
      />
      <span className="acc-pct">{w.usedPercent === null ? '—' : `${w.usedPercent}%`}</span>
      <span className="acc-rs">{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
      <span className="acc-pace">{paceText(w)}</span>
    </div>
  )
}

const Bar = ({ pct, at, label }: { pct: number; at?: number | null; label: string }) => (
  <span
    className="acc-bar"
    role="meter"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(pct)}
  >
    <i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    {at != null && <b style={{ left: `${at * 100}%` }} />}
  </span>
)

// The last row: the billing fact, its date in the reset column; Change (Set) and Reset for a date the human keeps.
function Billing({ e, onCharge }: { e: AccountEntry; onCharge?: (date: string) => void }) {
  const [edit, setEdit] = useState(false)
  const a = e.u?.account
  const bill = a?.billing && billingParts(a.billing, Date.now())
  const charge = onCharge && a?.kind === 'subscription' && a.id ? onCharge : undefined
  const set = a?.billing?.next !== undefined && !a.billing.estimated // the human's own date
  if (!bill && !charge) return null
  return (
    <div className="acc-bill">
      <span className="muted">{bill?.label ?? t('accounts.charge')}</span>
      <span className="acc-bill-val">
        {edit && charge ? (
          <ChargeInput
            value={a?.billing?.next !== undefined ? ymd(a.billing.next) : ''}
            saved={set}
            done={(d) => (setEdit(false), d !== undefined && charge(d))}
          />
        ) : (
          <>
            {bill && <span className="mono">{bill.date}</span>}
            {a?.billing?.estimated && (
              <span
                className="badge"
                title={t('accounts.estimate')}
              >
                {t('accounts.estimateTag')}
              </span>
            )}
            {charge && set && (
              <button
                type="button"
                className="link muted"
                onClick={() => charge('')}
              >
                {t('accounts.reset')}
              </button>
            )}
            {charge && (
              <button
                type="button"
                className="link"
                title={t('accounts.chargeSet')}
                onClick={() => setEdit(true)}
              >
                {t(bill ? 'accounts.edit' : 'accounts.set')}
              </button>
            )}
          </>
        )}
      </span>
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
