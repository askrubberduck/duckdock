// Labs: features in testing, their UI hidden until turned on (the app's and the TUI's palette "Labs"); kept in
// prefs.json (prefs.ts). Apart from prefs.ts, which is node-only, so the app can list them.
export const LABS = ['factory', 'views', 'board', 'mcp', 'vault', 'artifacts', 'tasks', 'subagents'] as const
export type Lab = (typeof LABS)[number]
// The labs the hosts follow too (settings.labs): shared settings, as dock.json's.
export const sharedLabs = (on: Lab[]) => ({
  board: on.includes('board'),
  artifacts: on.includes('artifacts'),
  tasks: on.includes('tasks'),
  subagents: on.includes('subagents'),
})
export const isSharedLab = (id: Lab) => id in sharedLabs([])
// The palettes list "Labs" only once its whole name is typed.
export const labsTyped = (q: string) => q.trim().replace(/^\//, '').toLowerCase() === 'labs'
