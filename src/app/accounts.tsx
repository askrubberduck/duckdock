/** @jsxImportSource react */
// The accounts page: every agent account seen from every connected host, once each, with its plan, limits and billing.
import { useRef, useState } from 'react'

import { accountsOf, setCharge, type Reading } from '../client/accounts.ts'
import { windowLabel } from '../client/models.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentUsage } from '../protocol.ts'
import { IconButton } from './ui/ui.tsx'
import { AccountCard, UsageReader } from './usage.tsx'

// The collapsed line: each window's fullest reading over every account ("5-hour 78% · Week 92%").
export function planSummary(us: (AgentUsage | null)[]) {
  const top = new Map<string, number>()
  for (const w of us.flatMap((u) => u?.windows ?? []))
    if (w.usedPercent !== null) top.set(w.label, Math.max(top.get(w.label) ?? 0, w.usedPercent))
  return [...top].map(([l, p]) => `${windowLabel(l)} ${p}%`).join(' · ')
}

// A reading worth a card: a known account, or limits read without one.
const shown = (r: Reading) => !!r.u && (!!r.u.account?.id || r.u.windows.length > 0 || !!r.u.credits)

export function Accounts({ client, close }: { client: Client; close: () => void }) {
  const [rs, setRs] = useState<Record<string, Reading>>({})
  const gets = useRef(new Map<string, (refresh?: boolean) => void>())
  const hosts = client.hosts()
  const readings = Object.values(rs)
  const entries = accountsOf(readings.filter(shown))
  const offline = hosts.filter((h) => !h.connected).map((h) => h.name)
  const none = readings.filter((r) => r.u && !shown(r))
  const loading = hosts.some((h) => h.connected && AGENTS.some((a) => !rs[`${h.name}/${a}`]?.u))
  const refresh = (agent: string, on: string[]) => on.forEach((h) => gets.current.get(`${h}/${agent}`)?.(true))
  return (
    <section
      className="work report"
      aria-label={t('accounts.title')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <span className="crumb">
          <b>{t('accounts.title')}</b> <span className="dim">{t('work.allHosts')}</span>
        </span>
        <span className="dim small">{planSummary(entries.map((e) => e.u))}</span>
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
        {offline.length > 0 && <p className="dim small">{t('accounts.offline', { hosts: offline.join(', ') })}</p>}
        {!entries.length ? (
          <p className="dim">{t(loading ? 'common.loading' : 'accounts.empty')}</p>
        ) : (
          <div className="report-plan-grid">
            {entries.map((e) => (
              <AccountCard
                key={e.key}
                e={e}
                refresh={() => refresh(e.agent, e.hosts)}
                onCharge={(d) => void setCharge(client, e.key, d).then(() => refresh(e.agent, e.hosts))}
              />
            ))}
          </div>
        )}
        {none.length > 0 && (
          <p className="dim small">
            {t('accounts.none', { list: none.map((r) => `${r.agent} (${r.host})`).join(', ') })}
          </p>
        )}
      </div>
    </section>
  )
}
