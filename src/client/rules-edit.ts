import type { ProjectId } from '../protocol.ts'
// A permission rule as the app's and the TUI's editors hold it (settings › Permissions & runtime, an approval's
// "Always…"): one line a field, examples a line each. Both editors render this; hostd parses what it saves.
import { REPO_ALLOW, commandOf, decide, lineOf, prefixOf, ruleMatches, ruleText, type RuleDecision } from '../rules.ts'
import type { PermissionRule } from '../settings-schema.ts'
import { words } from '../shell-words.ts'
import type { Client } from './types.ts'

export const DECISIONS: RuleDecision[] = ['allow', 'ask', 'deny']
export interface RuleDraft {
  decision: RuleDecision
  kind: 'command' | 'tool'
  line: string // the prefix ("git push|push-all") or the tool's name
  why: string
  match: string[] // one command a line
  notMatch: string[]
}
export const newDraft = (): RuleDraft => ({
  decision: 'deny',
  kind: 'command',
  line: '',
  why: '',
  match: [],
  notMatch: [],
})
export const draftOf = (r: PermissionRule): RuleDraft => ({
  decision: r.decision,
  kind: r.tool !== undefined ? 'tool' : 'command',
  line: ruleText(r),
  why: r.why ?? '',
  match: (r.match ?? []).map((ws) => ws.join(' ')),
  notMatch: (r.notMatch ?? []).map((ws) => ws.join(' ')),
})
// An example line as the words a rule reads: a command's, or a tool's name whole.
const exampleWords = (d: RuleDraft, s: string) => (d.kind === 'tool' ? [s.trim()] : (words(s) ?? []))
// The rule the draft saves; null: no command or tool yet (an unclosed quote too).
export function ruleOf(d: RuleDraft): PermissionRule | null {
  const head =
    d.kind === 'tool'
      ? d.line.trim()
        ? { tool: d.line.trim() }
        : null
      : prefixOf(d.line) && { prefix: prefixOf(d.line)! }
  if (!head) return null
  const ex = (xs: string[]) => xs.filter((x) => x.trim()).map((x) => exampleWords(d, x))
  const match = ex(d.match),
    notMatch = ex(d.notMatch)
  return {
    ...head,
    decision: d.decision,
    ...(d.why.trim() && { why: d.why.trim() }),
    ...(match.length && { match }),
    ...(notMatch.length && { notMatch }),
  }
}
// Each example's check: ok when a match line matches and a notMatch line does not. Save waits for every one.
export function examples(d: RuleDraft) {
  const r = ruleOf(d)
  const one = (s: string, want: boolean) => ({ s, ok: !!r && ruleMatches(r, exampleWords(d, s)) === want })
  return {
    match: d.match.filter((x) => x.trim()).map((s) => one(s, true)),
    notMatch: d.notMatch.filter((x) => x.trim()).map((s) => one(s, false)),
  }
}
export const savable = (d: RuleDraft) => {
  const e = examples(d)
  return !!ruleOf(d) && [...e.match, ...e.notMatch].every((x) => x.ok)
}
// A new rule's name: short and unique enough for one host's table (the human never types it).
export const newRuleKey = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
// The host patch that puts r under key k (null drops it): one rule, never the table another writer changed meanwhile.
export const rulePatch = (k: string, r: PermissionRule | null) => ({ permissions: { rules: { [k]: r } } })
// "Test a command": the rule that answers it, as a tool would ask (Bash's input.command).
export const testLine = (rules: Record<string, PermissionRule>, line: string) =>
  line.trim() ? decide(Object.values(rules), 'Bash', { command: line }) : undefined

// "Always…" on an approval: the request's command's first part as words, cut to keep (its first words; the rest go:
// the rule then holds any arguments after). A tool with no command: its name.
export function alwaysWords(
  tool: string,
  input: unknown,
): { kind: 'command' | 'tool'; words: string[]; parts: number } {
  const cmd = commandOf(input)
  const line = cmd === undefined ? undefined : lineOf(cmd) // as the rules read it: codex's zsh -lc, sudo, env cut
  const first = line?.parts[0]
  return first?.length
    ? { kind: 'command', words: first, parts: line!.parts.length }
    : { kind: 'tool', words: [tool], parts: 1 }
}
// The draft "Always…" saves: the words kept (keep of them, at least one), the decision picked.
export const alwaysDraft = (w: ReturnType<typeof alwaysWords>, keep: number, decision: RuleDecision): RuleDraft => ({
  ...newDraft(),
  decision,
  kind: w.kind,
  line: w.kind === 'tool' ? w.words[0]! : w.words.slice(0, Math.max(1, keep)).map(quoted).join(' '),
})
const quoted = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)

// r added to host's own rules (the host layer: an allow from a repo's file would hold nothing).
export const addHostRule = (call: Client['call'], host: string, r: PermissionRule) =>
  call(host, 'settings.setHost', { patch: rulePatch(newRuleKey(), r) })
// A host's rules as both editors show them: its own (the host layer, edited) and each repo's file's (read only), with
// how many allow rules that file has that hold nothing (settings.get's warning names each).
export type HostRules = {
  rules: Record<string, PermissionRule>
  repos: { name: string; rules: PermissionRule[]; ignored: number }[]
}
export async function readHostRules(call: Client['call'], host: string, projects: { id: ProjectId; name: string }[]) {
  const [v, repos] = await Promise.all([
    call(host, 'settings.get', {}),
    Promise.all(
      projects.map((p) =>
        call(host, 'settings.get', { project: p.id }).then((x) => ({
          name: p.name,
          rules: Object.values(x.file?.permissions?.rules ?? {}),
          ignored: (x.warning ?? '').split('; ').filter((w) => w.includes(REPO_ALLOW)).length,
        })),
      ),
    ),
  ])
  return { rules: v.host.permissions?.rules ?? {}, repos: repos.filter((r) => r.rules.length || r.ignored) }
}
export const setHostRule = (call: Client['call'], host: string, k: string, r: PermissionRule | null) =>
  call(host, 'settings.setHost', { patch: rulePatch(k, r) })
