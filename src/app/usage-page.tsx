/** @jsxImportSource react */
// The Usage page: every host's spend (report.tsx), and their agent accounts with limits (accounts.tsx), a tab each.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { t } from '../i18n/index.ts'
import type { AgentKind } from '../protocol.ts'
import { Accounts } from './accounts.tsx'
import type { WsClient } from './app-types.ts'
import { Report } from './report.tsx'
import { Tab, Tabs } from './ui/ui.tsx'

export type UsageTab = 'report' | 'accounts'

export function UsagePage({
  client,
  tab,
  setTab,
  close,
  nav,
  toHost,
}: {
  client: WsClient
  tab: UsageTab
  setTab: (tab: UsageTab) => void
  close: () => void
  nav?: ReactNode
  toHost: (agent: AgentKind, host: string) => void // Settings › Agents, that host's row open
}) {
  // the report stays once shown: its range and filters outlive a look at the accounts
  const [reported, setReported] = useState(tab === 'report')
  if (tab === 'report' && !reported) setReported(true)
  // each tab's page has its own bar: the focus moves to the new one's
  const was = useRef(tab)
  useEffect(() => {
    if (was.current === tab) return
    was.current = tab
    document.querySelector<HTMLElement>('.work:not([hidden]) > .topbar [role=tab][aria-selected=true]')?.focus()
  }, [tab])
  const tabs = (
    <Tabs
      label={t('usage.title')}
      className="bare"
    >
      {(['report', 'accounts'] as const).map((x) => (
        <Tab
          key={x}
          on={tab === x}
          onClick={() => setTab(x)}
        >
          {t(`usage.tab.${x}`)}
        </Tab>
      ))}
    </Tabs>
  )
  return (
    <>
      {reported && (
        <Report
          client={client}
          close={close}
          nav={nav}
          tabs={tabs}
          hidden={tab !== 'report'}
        />
      )}
      {tab === 'accounts' && (
        <Accounts
          client={client}
          close={close}
          nav={nav}
          tabs={tabs}
          toHost={toHost}
        />
      )}
    </>
  )
}
