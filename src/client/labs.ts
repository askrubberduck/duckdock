// Labs: features in testing, their UI hidden until turned on (the app's and the TUI's palette "Labs"); kept in
// prefs.json (prefs.ts). Apart from prefs.ts, which is node-only, so the app can list them.
export const LABS = ['factory', 'remote', 'views', 'board', 'mcp', 'vault', 'artifacts'] as const
export type Lab = (typeof LABS)[number]
// The palettes list "Labs" only once its whole name is typed.
export const labsTyped = (q: string) => q.trim().replace(/^\//, '').toLowerCase() === 'labs'
