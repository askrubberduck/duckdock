// Labs: features in testing, their UI hidden until turned on (the app's and the TUI's palette "Labs"); kept in
// prefs.json (prefs.ts). Apart from prefs.ts, which is node-only, so the app can list them.

export const LABS = ['factory', 'board', 'artifacts', 'browser', 'boxes', 'bots'] as const
export type Lab = (typeof LABS)[number]
// Each with its switch in the settings (the app's page, the TUI's /prefs), not among the Labs; `boxes` has one there
// too, but no host follows it, so a moved panel's copy can turn it.
export const SHARED_LABS = ['board', 'artifacts', 'browser'] as const satisfies readonly Lab[]
// The feed left beta and kept its switch.
export const isBeta = (id: Lab) => id !== 'board'
// The labs the hosts follow too (settings.labs): shared settings, as dock.json's.
export const sharedLabs = (on: Lab[]) => ({
  board: on.includes('board'),
  artifacts: on.includes('artifacts'),
  browser: on.includes('browser'),
  automations: true, // before 0.17.0: a host's switch, off till it is sent
  bots: on.includes('bots'),
})
// What the Labs list shows, in the app and the TUI. The hosts follow the bots too: a moved panel's copy can not turn them.
export const LABS_LISTED = ['factory', 'bots'] as const satisfies readonly Lab[]
export const toggled = (on: Lab[], id: Lab): Lab[] => (on.includes(id) ? on.filter((x) => x !== id) : [...on, id])
// The palettes list "Labs" only once its whole name is typed.
export const labsTyped = (q: string) => q.trim().replace(/^\//, '').toLowerCase() === 'labs'
