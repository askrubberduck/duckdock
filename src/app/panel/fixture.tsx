/** @jsxImportSource react */
// The right column's group of panel tabs as layout/main-area.tsx composes it (usePanel, its head, the tabs that fit
// places, a tab it lacks given way to the first), for a test that renders it with its own reads.
import type { Client } from '../../client/types.ts'
import type { PanelTab } from '../panes/registry.tsx'
import { Tab, Tabs } from '../ui/ui.tsx'
import { panelActs, panelHead, usePanel, type PanelProps } from './panel.tsx'

export function Panel({
  client,
  tab,
  setTab,
  ...c
}: Omit<PanelProps, 'wantArts'> & { client: Client; tab: PanelTab; setTab: (t: PanelTab) => void }) {
  const v = usePanel(client, { ...c, wantArts: tab === 'artifacts' }, null)
  if (!v) return null
  const on = v.tabs.includes(tab) ? tab : v.tabs[0]
  return (
    <div className="panel">
      {panelHead(v)}
      <div className="bar">
        <Tabs>
          {v.tabs.map((k) => (
            <Tab
              key={k}
              on={k === on}
              onClick={() => setTab(k)}
            >
              {v.p[k].title}
            </Tab>
          ))}
        </Tabs>
        {panelActs(v)}
      </div>
      {on && v.p[on].render()}
    </div>
  )
}
