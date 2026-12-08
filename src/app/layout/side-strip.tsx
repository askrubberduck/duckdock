/** @jsxImportSource react */
import type { Group } from '../../client/layout.ts'
import type { Panes } from '../hooks/use-panes.ts'
import { Tab, Tabs } from '../ui/ui.tsx'

// The right column folded by ⌘D (panes-split.html 6d): each group's tab labels on their side; a label
// opens it.
export const sideStrip = (ss: Group[], a: Pick<Panes, 'show'>, title: (p: string) => string) => (
  <>
    {ss.map((g, i) => (
      <Tabs key={i}>
        {g.panes.map((p) => (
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
