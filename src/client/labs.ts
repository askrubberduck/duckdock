// Labs: features in testing, their UI hidden until turned on (the app's and the TUI's palette "Labs"); kept in
// prefs.json (prefs.ts). Apart from prefs.ts, which is node-only, so the app can list them.
import { VIEWS_OFF } from '../protocol.ts'

export const LABS = ['factory', 'board', 'artifacts', 'browser', 'borrow', 'automations'] as const
export type Lab = (typeof LABS)[number]
// A beta each, with its switch in the settings (the app's page, the TUI's /prefs), not among the Labs.
export const SHARED_LABS = ['board', 'artifacts', 'browser'] as const satisfies readonly Lab[]
// The labs the hosts follow too (settings.labs): shared settings, as dock.json's.
export const sharedLabs = (on: Lab[]) => ({
  board: on.includes('board'),
  artifacts: on.includes('artifacts'),
  browser: on.includes('browser'),
  automations: on.includes('automations'),
  ...VIEWS_OFF,
})
// A moved panel's copy (prefs.dockCopy) cannot turn a lab that the hosts follow.
export const labLocked = (id: Lab, copy?: boolean) => !!copy && id in sharedLabs([])
// What the Labs list shows, in the app and the TUI.
export const LABS_LISTED = ['factory', 'borrow', 'automations'] as const satisfies readonly Lab[]
export const toggled = (on: Lab[], id: Lab): Lab[] => (on.includes(id) ? on.filter((x) => x !== id) : [...on, id])
// The palettes list "Labs" only once its whole name is typed.
export const labsTyped = (q: string) => q.trim().replace(/^\//, '').toLowerCase() === 'labs'
