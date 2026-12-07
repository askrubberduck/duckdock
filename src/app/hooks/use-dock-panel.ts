// App's dock and the right column's panel: the dock's state with its acts, and showing the column (a narrow window's
// fold, a phone's pane, a tablet's drawer) for a run, a panel tab or a dock tab asked for from outside it.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import { panelPane } from '../../client/layout.ts'
import { useTerms, type usePorts } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { useDock, type useScripts } from '../dock.tsx'
import { terminals } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import type { PanelTab } from '../panes/registry.tsx'
import { setPrefs } from '../prefs.ts'
import type { useLayout } from './use-layout.ts'
import type { Panes } from './use-panes.ts'
import type { WsRow } from './use-workspace.ts'

export function useDockPanel({
  client,
  wsRow,
  ports,
  scripts,
  panel,
  setPanel,
  setTick,
  setSeen,
  setOverlay,
  panes,
  layout: { phone, tablet, drawers, setUnfold },
}: {
  client: WsClient
  wsRow: WsRow | undefined
  ports: ReturnType<typeof usePorts>
  scripts: ReturnType<typeof useScripts>
  panel: PanelTab
  setPanel: Dispatch<SetStateAction<PanelTab>>
  setTick: Dispatch<SetStateAction<number>>
  setSeen: Dispatch<SetStateAction<number>>
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  panes: Pick<Panes, 'awayPanel' | 'setView'>
  layout: Pick<ReturnType<typeof useLayout>, 'phone' | 'tablet' | 'drawers' | 'setUnfold'>
}) {
  const dock = useDock(
    client,
    wsRow ? { host: wsRow.host.name, id: wsRow.ws.id, dir: wsRow.ws.dir } : null,
    () => setTick((n) => n + 1),
    () => setSeen((n) => n + 1),
    ports.length,
    useTerms(wsRow?.host.name, wsRow?.ws.id, terminals()),
    (name, end) =>
      setOverlay({
        k: 'confirm',
        text: t('term.endAsk', { name }),
        label: t('term.end'),
        act: () => (unfoldSide(), end()), // the question closed a phone's pane
      }),
  )
  const shown = useRef(false)
  useEffect(() => void (shown.current ? setUnfold(true) : (shown.current = true)), [panel, dock.tab])
  // the right column shown though a narrow window folded it; a phone or tablet's: its right pane/drawer opened
  const unfoldSide = () => (tablet || phone ? drawers.showRight() : setUnfold(true))
  const showRun = () => (unfoldSide(), dock.show('run'))
  // a panel tab asked for from outside the column (sidebar badges, All changes) shows the column too; one moved into
  // the main area shows there
  const showPanel = (x: PanelTab) => {
    if (panes.awayPanel(x)) return panes.setView(panelPane(x))
    if (phone && typeof dock.tab === 'number') dock.show('terms') // it covers the panel there
    setPanel(x)
    unfoldSide()
    setPrefs({ sideOpen: true })
  }
  const defScript = scripts.find((s) => s.default) ?? scripts[0]
  return { dock, unfoldSide, showRun, showPanel, defScript }
}
