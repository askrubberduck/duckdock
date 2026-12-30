// The pool for a chat's commands (Session.box pool): its agent's heavy programs go where they end first (hostd/sessions/heavy.ts).
// Free of zod and node imports.

// The exit code by which `duckdock heavy` tells its wrapper to run the program itself (hostd/heavy/shim.ts).
export const HEAVY_NOT = 213
// The line that a program that ran on another host puts before its output: the agent reads it, and the chat's row shows
// the host (client/chat/steps.ts).
export const heavyHead = (r: { name: string; host: string; ms: number }) =>
  `duckdock: ${r.name} ran on ${r.host}, ${Math.max(1, Math.round(r.ms / 1000))} s`
export const readHeavyHead = (text: string) =>
  [...text.matchAll(/^duckdock: .+ ran on (.+), \d+ s$/gm)].map((m) => m[1]!)
