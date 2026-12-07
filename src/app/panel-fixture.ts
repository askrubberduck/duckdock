// The right panel as main.tsx composes it (usePanel, then panelBody), for a test that renders it with its own reads.
import type { Client } from '../client/types.ts'
import { panelBody, usePanel, type PanelProps } from './panel.tsx'
import type { PanelTab } from './panes/registry.tsx'

export function Panel({
  client,
  tab,
  setTab,
  ...c
}: Omit<PanelProps, 'want' | 'wantArts'> & { client: Client; tab: PanelTab; setTab: (t: PanelTab) => void }) {
  const v = usePanel(client, { ...c, want: tab, wantArts: false }, null)
  return v && panelBody(v, setTab, () => false)
}
