// before 0.18.0: forms of stored data that the schemas take no more. hostd rewrites its own at its start; a library, a
// list of automations or a chat that comes from an older hostd is fitted before its parse. All of it goes with that minor.
import { isObj } from './settings.ts'

const isBot = (a: unknown) =>
  isObj(a) && Array.isArray(a.sources) && a.sources.some((s) => isObj(s) && s.kind === 'bot')

// kits.json, vault.json, automations.json or automation.sync's params, changed in place. kept: a mark that nothing reads.
// A messenger's bot was an automation, and nothing runs one.
export function fitLibrary(v: unknown) {
  if (!isObj(v)) return v
  for (const x of [v, ...(Array.isArray(v.entries) ? v.entries : [])]) if (isObj(x)) delete x.kept
  if (Array.isArray(v.automations)) v.automations = v.automations.filter((a) => !isBot(a))
  return v
}

// A chat could name the hosts of its commands itself (auto). Now the pool decides. db.ts does the same to its rows.
export function fitChats(v: unknown) {
  for (const x of Array.isArray(v) ? v : []) {
    const box = isObj(x) && isObj(x.opts) && x.opts.box
    if (isObj(box) && 'auto' in box) (delete box.auto, (box.pool = true))
  }
  return v
}
