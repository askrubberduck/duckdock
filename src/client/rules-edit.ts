import { AGENT_TRAITS } from '../agents.ts'
import { t, tn } from '../i18n/index.ts'
import { AGENTS } from '../protocol.ts'
import type { AgentKind, AskReview, GateConfig, HostSettings, ProjectId, SessionEvent } from '../protocol.ts'
// A permission rule as the app's and the TUI's editors hold it (settings › Permissions & runtime, an approval's
// "Always…"): one line a field, examples a line each. Both editors render this; hostd parses what it saves.
import { REPO_ALLOW, commandOf, decide, lineOf, prefixOf, ruleMatches, ruleText, type RuleDecision } from '../rules.ts'
import type { PermissionRule } from '../settings-schema.ts'
import { quoted, words } from '../shell-words.ts'
import { configLabel } from './models.ts'
import { readSettings } from './scope.ts'
import { denied } from './steps.ts'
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
  match: (r.match ?? []).map((ws) => ws.map(quoted).join(' ')),
  notMatch: (r.notMatch ?? []).map((ws) => ws.map(quoted).join(' ')),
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
// How many of the command's words "Always…" keeps first: the agent's proposed prefix when the command starts with it
// (its rule then holds any arguments after), else every word.
export function firstCut(w: ReturnType<typeof alwaysWords>, prefix?: readonly string[]) {
  const ok = w.kind === 'command' && !!prefix?.length && prefix.length <= w.words.length
  return ok && prefix.every((x, i) => x === w.words[i]) ? prefix.length : w.words.length
}
// The draft "Always…" saves: the words kept (keep of them, at least one), the decision picked.
export const alwaysDraft = (w: ReturnType<typeof alwaysWords>, keep: number, decision: RuleDecision): RuleDraft => ({
  ...newDraft(),
  decision,
  kind: w.kind,
  line: w.kind === 'tool' ? w.words[0]! : w.words.slice(0, Math.max(1, keep)).map(quoted).join(' '),
})

// r added to host's own rules (the host layer: an allow from a repo's file would hold nothing).
export const addHostRule = (call: Client['call'], host: string, r: PermissionRule) =>
  call(host, 'settings.setHost', { patch: rulePatch(newRuleKey(), r) })
// A host's rules as both editors show them: its own (the host layer, edited) and each repo's file's (read only), with
// how many allow rules that file has that hold nothing (settings.get's warning names each).
export type HostRules = {
  rules: Record<string, PermissionRule>
  repos: { name: string; rules: PermissionRule[]; ignored: number }[]
  review?: GateConfig | false // the approvals' reviewer, HostSettings.permissions.review.model
  typesafe?: string // the host's TypeSafe model, its label's
  codexServer?: boolean // one codex app-server for the host's chats
  agentRounds?: number // the review rounds a chat's agent may start, HostSettings.permissions.review.agentRounds
}
export async function readHostRules(call: Client['call'], host: string, projects: { id: ProjectId; name: string }[]) {
  const [v, repos] = await Promise.all([
    readSettings(call, host),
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
  return { ...hostRulesOf(v.host), repos: repos.filter((r) => r.rules.length || r.ignored) }
}
// A host layer's own rules, reviewer and codex server, as HostRules holds them.
export const hostRulesOf = (h: HostSettings): Omit<HostRules, 'repos'> => ({
  rules: h.permissions?.rules ?? {},
  review: h.permissions?.review?.model,
  typesafe: h.typesafe?.model,
  codexServer: !!h.permissions?.codexServer,
  agentRounds: h.permissions?.review?.agentRounds,
})
// A host's permissions in one line, its row's in both editors: its own rules' count, its reviewer, codex's server.
export function permSummary(hr: Omit<HostRules, 'repos'>) {
  const n = Object.keys(hr.rules).length
  return [
    n ? tn('perm.count', n) : t('perm.noRules'),
    hr.review ? `${t('perm.sumReviewer')}: ${configLabel(hr.review, hr.typesafe)}` : t('perm.noReviewer'),
    `codex: ${t(hr.codexServer ? 'perm.sumShared' : 'perm.sumOwn')}`,
  ].join(' · ')
}
export const setHostRule = (call: Client['call'], host: string, k: string, r: PermissionRule | null) =>
  call(host, 'settings.setHost', { patch: rulePatch(k, r) })
export const setCodexServer = (call: Client['call'], host: string, on: boolean) =>
  call(host, 'settings.setHost', { patch: { permissions: { codexServer: on } } })
// The review rounds a chat's agent may start; null: the default (REVIEW_AGENT_ROUNDS).
export const setAgentRounds = (call: Client['call'], host: string, n: number | null) =>
  call(host, 'settings.setHost', { patch: { permissions: { review: { agentRounds: n } } } })
// The host's reviewer; null (Off) writes false, over an app layer's model too.
export const setReviewer = (call: Client['call'], host: string, c: GateConfig | null) =>
  call(host, 'settings.setHost', { patch: { permissions: { review: { model: c ?? false } } } })

// A root host's agents that would not start in bypass: on, and their CLI's rootBypass var is not "1" (the agent's env,
// else the host's). The factory, review_request and views start bypass whatever defaultPermission says. The host's
// own layer: hostd reads defaultPermission from it alone.
export const rootBlocked = (h: HostSettings) =>
  AGENTS.filter((a) => {
    const v = AGENT_TRAITS[a].rootBypass,
      ag = h.agents?.[a]
    return !!v && !ag?.off && (ag?.env?.[v] ?? h.env?.[v]) !== '1'
  })
// The human's way out for a root host (hostform's pick). Both set the CLI's var, for hostd's own bypass agents; auto
// also makes chats ask by default.
export type RootFix = 'auto' | 'bypass'
export const rootPatch = (a: AgentKind, how: RootFix) => ({
  env: { [AGENT_TRAITS[a].rootBypass!]: '1' },
  ...(how === 'auto' && { defaultPermission: 'auto' as const }),
})
export async function fixRoot(call: Client['call'], host: string, how: RootFix) {
  const blocked = rootBlocked((await readSettings(call, host)).host)
  if (!blocked.length) return
  const agents = Object.fromEntries(blocked.map((a) => [a, rootPatch(a, how)]))
  await call(host, 'settings.setHost', { patch: { agents } })
}

// Who answered an ask when the human did not, in words: a rule ("denied by the rule «git push»") or an auto chat's
// reviewer ("allowed by the reviewer · risk low"), or the agent that withdrew it; the human's deny that stopped the turn
// says so; null: the human's plain answer. The app's and the TUI's transcripts.
export function answeredBy(e: Extract<SessionEvent, { type: 'approval_resolved' }>): string | null {
  const no = denied(e.decision)
  if (e.stop) return t('decision.denyStop')
  if (e.by === 'agent') return t(no ? 'perm.withdrawn' : 'perm.agentAllowed')
  if (e.by === 'rule') return `${t(no ? 'perm.denied' : 'perm.allowed')} «${e.rule}»`
  if (e.by === 'reviewer')
    return `${t(no ? 'perm.reviewerDenied' : 'perm.reviewerAllowed')}${e.risk ? ` · ${t('perm.riskOf', { risk: t(`perm.risk.${e.risk}`) })}` : ''}`
  return null
}
// What an auto chat's reviewer said of an ask it left to the human.
export const reviewText = (r: AskReview) =>
  'failed' in r
    ? t(
        r.failed === 'timeout'
          ? 'perm.reviewerLate'
          : r.failed === 'large'
            ? 'perm.reviewerLarge'
            : 'perm.reviewerFailed',
      )
    : `${t('perm.reviewerAsks')} · ${t('perm.riskOf', { risk: t(`perm.risk.${r.risk}`) })}${r.why ? ` · ${r.why}` : ''}`
