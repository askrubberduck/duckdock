/** @jsxImportSource react */
// The Usage page's Accounts and limits tab: every agent account seen from every connected host, once each, grouped by
// agent, with its limits and billing. A stored hide does not fold a row.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import {
  accountsOf,
  billingParts,
  setCharge,
  tierText,
  ymd,
  type AccountEntry,
  type Reading,
} from '../client/accounts.ts'
import { useSlowTick } from '../client/clock.ts'
import { AGENT_NAME } from '../client/look.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentKind } from '../protocol.ts'
import { ProviderUsage } from './provider-limits.tsx'
import { UsageBar } from './report.tsx'
import { IconButton } from './ui/ui.tsx'
import { consoleOf, updatedText, UsageReader } from './usage.tsx'

// A reading worth a row: a known account, or limits read without one.
const shown = (r: Reading) => !!r.u && (!!r.u.account || r.u.windows.length > 0 || !!r.u.credits)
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
  useSlowTick()
  const now = Date.now()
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
      now={now}
      toHost={(h) => toHost(e.agent, h)}
      onCharge={(d) => void setCharge(client, e.key, d).then(() => refresh(e.agent, e.hosts))}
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
              <h2 className="acc-gh">{AGENT_NAME[a]}</h2>
              {xs.map(row)}
            </div>,
          ]
        : []
    })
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
        {ready && notes.length > 0 && (
          <p
            className="acc-notes muted trunc"
            title={notes.join('\n')}
          >
            {notes.join(' · ')}
          </p>
        )}
        {!ready ? (
          <p className="muted">{t('common.loading')}</p>
        ) : !entries.length ? (
          <p className="muted">{t('accounts.empty')}</p>
        ) : (
          groups(entries)
        )}
      </div>
    </section>
  )
}

export function AccountRow({
  e,
  now = Date.now(),
  toHost,
  onCharge,
}: {
  e: AccountEntry
  now?: number
  toHost: (host: string) => void
  onCharge?: (date: string) => void
}) {
  const u = e.u,
    a = u?.account
  const who = a?.name ?? a?.email ?? a?.plan ?? AGENT_NAME[e.agent]
  const facts = [a?.tier && tierText(a.tier), a?.org, a?.role].filter(Boolean).join(' · ')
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
      </div>
      <div className="acc-limits">
        {u && !a && AGENT_TRAITS[e.agent].usage === null && !u.windows.length && !u.credits ? (
          <span className="meta">{t('usage.none', { agent: AGENT_NAME[e.agent] })}</span>
        ) : (
          <ProviderUsage
            u={u}
            now={now}
            spent={e.spent}
          />
        )}
        {a?.kind === 'apiKey' && (
          <div className="meta">
            {t('usage.perToken')} {consoleOf(e.agent, e.hosts[0])}
          </div>
        )}
      </div>
      <div className="acc-who muted">
        {e.hosts.map((host) => (
          <button
            key={host}
            type="button"
            className="link mono"
            title={t('accounts.toAgent', { agent: AGENT_NAME[e.agent], host })}
            onClick={() => toHost(host)}
          >
            {host}
          </button>
        ))}
        {u && <span className="acc-read">{updatedText(u)}</span>}
      </div>
      <Billing
        e={e}
        onCharge={onCharge}
      />
    </div>
  )
}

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
                className="acc-est"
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
