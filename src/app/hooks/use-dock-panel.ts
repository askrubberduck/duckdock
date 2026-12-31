// App's dock and the right column's panel: the dock's state with its acts, and showing the column (a narrow window's
// or ⌘D's fold, a phone's pane, a tablet's drawer) for a run, a panel tab or a dock tab asked for from outside it.
import { useEffect, type Dispatch, type SetStateAction } from 'react'

import { panelPane } from '../../client/layout.ts'
import { useTerms, type usePorts } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { useDock, type useScripts } from '../layout/dock.tsx'
import type { SetDialog } from '../overlay.ts'
import type { PanelTab } from '../panes/registry.tsx'
import { terminals } from '../shared-prefs.ts'
import type { useLayout } from './use-layout.ts'
import type { Panes } from './use-panes.ts'
import type { WsRow } from './use-workspace.ts'

export function useDockPanel({
  client,
  wsRow,
  runs,
  ports,
  scripts,
  setTick,
  setSeen,
  setDialog,
  panes,
  layout: { phone, tablet, drawers, setUnfold },
}: {
  client: WsClient
  wsRow: WsRow | undefined
  runs: WsRow | undefined // useDock runs
  ports: ReturnType<typeof usePorts>
  scripts: ReturnType<typeof useScripts>
  setTick: Dispatch<SetStateAction<number>>
  setSeen: Dispatch<SetStateAction<number>>
  setDialog: SetDialog
  panes: Pick<
    Panes,
    'inMain' | 'setView' | 'show' | 'foldDock' | 'putBeside' | 'putTab' | 'shown' | 'rightOpen' | 'toggleSide'
  >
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
      setDialog({
        k: 'confirm',
        text: t('term.endAsk', { name }),
        label: t('term.end'),
        act: () => (unfoldSide(), end()), // the question closed a phone's pane
      }),
    // '': the phone's list of terminals, which is no pane
    (p, beside) => {
      unfoldSide()
      if (p && beside && !phone)
        if ('side' in beside) panes.putBeside(p, beside.to, beside.side)
        else panes.putTab(p, beside.to, beside.after)
      else if (p) panes.show(p)
      else if (phone) panes.foldDock(false)
    },
    runs?.ws,
  )
  // a terminal shown in a group from its tab (a host's, started elsewhere) stays mounted, as one shown from the dock
  useEffect(() => {
    for (const x of dock.mine) if (!x.opened && panes.shown.includes(`term:${x.n}`)) dock.mount(x.tid)
  })
  // the right column shown though a narrow window or ⌘D folded it; a phone or tablet's: its right pane/drawer opened
  const unfoldSide = () =>
    tablet || phone ? drawers.showRight() : (setUnfold(true), !panes.rightOpen && panes.toggleSide())
  const showRun = () => dock.show('run')
  // a panel tab asked for from outside the column (sidebar badges, All changes) shows the column too; one in the main
  // area shows there
  const showPanel = (x: PanelTab) => {
    const p = panelPane(x)
    if (panes.inMain(p)) return panes.setView(p)
    panes.show(p)
    unfoldSide()
  }
  const defScript = scripts.find((s) => s.default) ?? scripts[0]
  return { dock, unfoldSide, showRun, showPanel, defScript }
}
