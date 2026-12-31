// Permission rules (settings permissions.rules), in the style of codex's execpolicy: hostd answers an agent's
// approval request by them, the clients test a command against them and write one. Zod- and node-free.
// ponytail: a convenience, not a sandbox. A deny sees through ; && | sh -c sudo env /bin/…, not through scripts, aliases
// or $(…): those fall to the human unless a tool rule (Bash) allows every line.
import type { PermissionRule } from '../schema/settings.ts'
import { commands, SHELLS, words } from './shell-words.ts'

// A repo file's allow rule is dropped with this (node/settings-layers.ts checkProject, SettingsView.warning); clients count by it.
export const REPO_ALLOW = "a repo's file may only ask or deny"
export type RuleDecision = PermissionRule['decision']
type RuleVerdict = { decision: RuleDecision; rule: PermissionRule }
const STRICT: Record<RuleDecision, number> = { allow: 0, ask: 1, deny: 2 }
// The strictest of vs: deny over ask over allow.
const pick = (vs: (RuleVerdict | undefined)[]) =>
  vs.reduce<RuleVerdict | undefined>(
    (a, v) => (v && (!a || STRICT[v.decision] > STRICT[a.decision]) ? v : a),
    undefined,
  )
// claude's mcp__server__tool, codex's server.tool and opencode's duckdock_tool name one tool.
const canon = (tool: string) =>
  /^(?:mcp__(.+?)__|(duckdock)_)(.+)$/.exec(tool)?.slice(1).filter(Boolean).join('.') ?? tool
// Wrappers that run the rest of the line, with their flags that take a value (sudo -u root, nice -n 5).
const WRAP: Record<string, string[]> = {
  sudo: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'],
  env: ['-u', '-C', '-S'],
  nice: ['-n'],
  exec: ['-a'],
  nohup: [],
  time: [],
  command: [],
  xargs: ['-I', '-L', '-n', '-P', '-s', '-d', '-E'],
  timeout: ['-s', '-k'],
}
// The human's account can write /usr/local/bin and /opt/homebrew/bin: a shell there is as trusted as git there.
const SYSTEM_BIN = /^\/(usr\/(local\/)?)?bin\/\w+$|^\/opt\/homebrew\/bin\/\w+$/
const base = (w: string) => w.slice(w.lastIndexOf('/') + 1) // /bin/rm is rm
// Words that run more than a plain command shows: a rule allows none of them.
const RUNS = new Set(['eval', 'source', '.'])
const EXECS = new Set(['-exec', '-execdir', '-ok', '-okdir'])

// One command's words as a rule reads them: leading NAME=value and wrappers (sudo, env…) cut, which makes the line
// unsafe (no allow); a shell's -c line (/bin/zsh -lc '…', codex's) read as its own.
function unwrap(ws: string[], out: { parts: string[][]; unsafe: boolean }) {
  let i = 0
  for (; i < ws.length; i++) {
    if (/^\w+=/.test(ws[i]!)) continue
    const flags = WRAP[base(ws[i]!)]
    if (!flags) break
    const timeout = base(ws[i]!) === 'timeout'
    while (ws[i + 1]?.startsWith('-')) i += flags.includes(ws[i + 1]!) ? 2 : 1 // a wrapper's flags, a value after some
    if (timeout) i++ // its duration
  }
  if (i) out.unsafe = true
  const rest = ws.slice(i)
  if (!rest.length) return
  // A shell's -c: its flag groups alone between (bash --rcfile x, bash ./x.sh -c… are no such line)
  let c = SHELLS.has(base(rest[0]!)) ? 1 : 0
  while (c && /^-[a-z]+$/.test(rest[c] ?? '') && !rest[c]!.includes('c')) c++
  if (c && /^-[a-z]*c[a-z]*$/.test(rest[c] ?? '') && rest[c + 1] !== undefined) {
    // read whole as its own line: codex runs every command so, a rule holds for what it runs. A shell by a path other
    // than the system's (./zsh) may be any program: denies still read its line, nothing is allowed.
    if (rest[0]!.includes('/') && !SYSTEM_BIN.test(rest[0]!)) out.unsafe = true
    const inner = commands(rest[c + 1]!)
    if (!inner) return void (out.unsafe = true)
    out.unsafe ||= inner.unsafe
    for (const p of inner.parts) unwrap(p, out)
    return
  }
  // a path (/bin/rm, ./ls) is matched by its name for a deny, never allowed: ./ls may be any program
  if (rest[0]!.includes('/') || RUNS.has(base(rest[0]!)) || rest.some((w) => EXECS.has(w))) out.unsafe = true
  out.parts.push([base(rest[0]!), ...rest.slice(1)])
}
// A request's command line: its command (claude, codex), or a shell ask's patterns (opencode's, one command each).
export function commandOf(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return
  const o = input as { command?: unknown }
  return typeof o.command === 'string' ? o.command : undefined
}
// The commands a line runs, as rules read them; unsafe: none may be allowed. null: no command.
export function lineOf(cmd: string) {
  const c = commands(cmd)
  const line = { parts: [] as string[][], unsafe: !c || c.unsafe }
  for (const p of c?.parts ?? []) unwrap(p, line)
  return line
}

// Whether r matches a command's words, or for a tool rule a tool's name as its one word (the self-test examples).
export const ruleMatches = (r: Pick<PermissionRule, 'tool' | 'prefix'>, ws: readonly string[]) =>
  r.tool !== undefined
    ? ws.length === 1 && canon(ws[0]!) === canon(r.tool)
    : !!r.prefix && ws.length >= r.prefix.length && r.prefix.every((alts, i) => alts.includes(ws[i]!))

// The rules' answer to a request: the strictest rule that holds, or undefined (no rule: the human answers). A command
// joined by ; && | holds a rule only when each part does, a deny of any part denies it; an unsafe line allows nothing.
export function decide(rules: readonly PermissionRule[], tool: string, input: unknown): RuleVerdict | undefined {
  const hit = (ws: string[], tools: boolean) =>
    pick(
      rules
        .filter((r) => (tools ? r.tool !== undefined : r.prefix !== undefined) && ruleMatches(r, ws))
        .map((rule) => ({ decision: rule.decision, rule })),
    )
  const byTool = hit([tool], true)
  const cmd = commandOf(input)
  if (cmd === undefined) return byTool
  const line = lineOf(cmd)
  const per = line.parts.map((ws) => hit(ws, false))
  const deny = per.find((v) => v?.decision === 'deny')
  if (deny) return deny
  let v = per.every(Boolean) ? pick(per) : per.find((x) => x?.decision === 'ask')
  if (line.unsafe && v?.decision === 'allow') v = undefined
  return pick([byTool, v])
}

// A rule as one line: its tool, or its prefix with alternatives joined by | ("git push|push-all").
export const ruleText = (r: Pick<PermissionRule, 'tool' | 'prefix'>) =>
  r.tool ?? (r.prefix ?? []).map((alts) => alts.join('|')).join(' ')
// The commands that the deny rules of rs name, a line for each choice of alternatives ("git push").
export const deniedLines = (rs: readonly PermissionRule[]) =>
  rs
    .filter((r) => r.decision === 'deny')
    .flatMap((r) => (r.prefix ?? []).reduce((ls, alts) => ls.flatMap((l) => alts.map((a) => `${l} ${a}`)), ['']))
    .flatMap((l) => l.trim() || [])
// What the agent reads when a rule denies its command.
export const denial = (r: PermissionRule) => `denied by the human's rule "${ruleText(r)}"${r.why ? `: ${r.why}` : ''}`
// A typed prefix line back: each word's alternatives split at |. null: no word, or an unclosed quote.
export function prefixOf(line: string): string[][] | null {
  const ws = words(line)
  const p = ws?.map((w) => w.split('|').filter(Boolean)).filter((a) => a.length)
  return p?.length ? p : null
}
// The first example r fails, as the settings' path says it (permissionRule's refine and the editors' check).
export function selfTest(r: PermissionRule): { at: 'match' | 'notMatch'; i: number } | undefined {
  const m = (r.match ?? []).findIndex((ws) => !ruleMatches(r, ws))
  if (m >= 0) return { at: 'match', i: m }
  const n = (r.notMatch ?? []).findIndex((ws) => ruleMatches(r, ws))
  return n >= 0 ? { at: 'notMatch', i: n } : undefined
}
