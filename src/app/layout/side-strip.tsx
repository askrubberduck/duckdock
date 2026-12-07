/** @jsxImportSource react */
import type { Group } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { Panes } from '../hooks/use-panes.ts'
import { IconButton, Tab, Tabs } from '../ui/ui.tsx'
import { inOrder } from './pane-menu.ts'

// The right column folded by ⌘D (panes-split.html 6d): the toggle, then each group's tab labels on their side; a label
// opens it.
export const sideStrip = (ss: Group[], a: Pick<Panes, 'toggleSide' | 'show'>, title: (p: string) => string) => (
  <>
    <IconButton
      icon="chevronDown"
      className="fold"
      label={t('bar.side')}
      onClick={a.toggleSide}
    />
    {ss.map((g, i) => (
      <Tabs key={i}>
        {inOrder(g.panes).map((p) => (
          <Tab
            key={p}
            on={false}
            onClick={() => a.show(p)}
          >
            {title(p)}
          </Tab>
        ))}
      </Tabs>
    ))}
  </>
)
