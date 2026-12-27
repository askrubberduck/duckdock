// Labs: features in testing, their UI hidden until turned on (the app's and the TUI's palette "Labs"); kept in
// prefs.json (prefs.ts). Apart from prefs.ts, which is node-only, so the app can list them.
import { VIEWS_OFF } from '../protocol.ts'

export const LABS = ['factory', 'board', 'artifacts', 'browser', 'boxes', 'automations', 'acp'] as const
export type Lab = (typeof LABS)[number]
// Each with its switch in the settings (the app's page, the TUI's /prefs), not among the Labs.
export const SHARED_LABS = ['board', 'artifacts', 'automations', 'browser'] as const satisfies readonly Lab[]
// The feed left beta and kept its switch.
export const isBeta = (id: Lab) => id !== 'board'
// The labs the hosts follow too (settings.labs): shared settings, as dock.json's.
export const sharedLabs = (on: Lab[]) => ({
  board: on.includes('board'),
  artifacts: on.includes('artifacts'),
  browser: on.includes('browser'),
  automations: on.includes('automations'),
  ...VIEWS_OFF,
})
// What the Labs list shows, in the app and the TUI: none that the hosts follow, so a moved panel's copy can turn them.
export const LABS_LISTED = ['factory', 'boxes', 'acp'] as const satisfies readonly Lab[]
export const toggled = (on: Lab[], id: Lab): Lab[] => (on.includes(id) ? on.filter((x) => x !== id) : [...on, id])
// The palettes list "Labs" only once its whole name is typed.
export const labsTyped = (q: string) => q.trim().replace(/^\//, '').toLowerCase() === 'labs'
