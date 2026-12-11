/** @jsxImportSource react */
// The Usage page's Accounts and limits tab: every agent account seen from every connected host, once each, with its plan, limits and billing.
import { useRef, useState, type ReactNode } from 'react'

import { accountsOf, setCharge, type AccountEntry, type Reading } from '../client/accounts.ts'
import { AGENT_NAME } from '../client/look.ts'
import { windowLevel as level } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type UsageWindow } from '../protocol.ts'
import { Lcd } from './ui/gauge.tsx'
import { IconButton } from './ui/ui.tsx'
import { AccountCard, UsageReader } from './usage.tsx'

// The head's line: each account's fullest window read (claude 11%, codex 42%).
export function planSummary(es: Pick<AccountEntry, 'key' | 'agent' | 'u'>[]) {
  return es.flatMap((e) => {
    const ws = (e.u?.windows ?? []).filter((w) => w.usedPercent !== null)
    const w = ws.reduce<UsageWindow | null>((x, y) => (!x || y.usedPercent! > x.usedPercent! ? y : x), null)
    return w ? [{ key: e.key, agent: e.agent, w }] : []
  })
}

// A reading worth a card: a known account, or limits read without one.
const shown = (r: Reading) => !!r.u && (!!r.u.account?.id || r.u.windows.length > 0 || !!r.u.credits)

export function Accounts({
  client,
  close,
  nav,
  tabs,
  toHost,
}: {
  client: Client
  close: () => void
  nav?: ReactNode
  tabs?: ReactNode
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
  const refresh = (agent: string, on: string[]) => on.forEach((h) => gets.current.get(`${h}/${agent}`)?.(true))
  return (
    <section
      className="work report"
      aria-label={t('usage.tab.accounts')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        {nav}
        <span className="crumb">
          <b>{t('usage.title')}</b> <span className="muted">{t('accounts.scope')}</span>
        </span>
        {tabs}
        <span className="accounts-sum">
          {planSummary(entries).map(({ key, agent, w }) => (
            <span
              key={key}
              className={`level ${level(w)}`}
            >
              {AGENT_NAME[agent]} <Lcd pct={w.usedPercent} />
            </span>
          ))}
        </span>
        <span className="grow" />
        <IconButton
          icon="refresh"
          label={t('common.refresh')}
          onClick={() => gets.current.forEach((g) => g(true))}
        />
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div className="report-body">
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
        {!entries.length ? (
          <p className="muted">{t(loading ? 'common.loading' : 'accounts.empty')}</p>
        ) : (
          <div className="report-plan-grid">
            {entries.map((e) => (
              <AccountCard
                key={e.key}
                e={e}
                refresh={() => refresh(e.agent, e.hosts)}
                toHost={(h) => toHost(e.agent, h)}
                onCharge={(d) => void setCharge(client, e.key, d).then(() => refresh(e.agent, e.hosts))}
              />
            ))}
          </div>
        )}
        {(offline.length > 0 || none.length > 0) && (
          <div className="muted report-notes">
            {offline.length > 0 && <div>{t('accounts.offline', { hosts: offline.join(', ') })}</div>}
            {none.length > 0 && (
              <div>
                {t('accounts.none', { list: none.map((r) => `${AGENT_NAME[r.agent]} (${r.host})`).join(', ') })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
