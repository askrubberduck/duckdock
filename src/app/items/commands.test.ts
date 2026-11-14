import { expect, test } from 'bun:test'

import { setPrefs } from '../prefs.ts'
import { commandItems } from './commands.tsx'

// The Dock command with the right column hidden shows it the one way main.tsx has (unfoldSide: a tablet's drawer opened).
test('the Dock command shows a hidden right column through unfoldSide', () => {
  let shown = 0
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const cmds = commandItems(
    { rightOpen: false, wsRow: { host: { name: 'h' }, ws: { id: 'w', projectId: 'p', dir: '/w' } } } as never,
    fake({ unfoldSide: () => shown++, viewsOf: () => [] }),
  )
  cmds.find((c) => c.id === 'dock')!.run()
  expect(shown).toBe(1)
  setPrefs({ sideOpen: true, dockMin: false })
})
