import { agentHeld, type AgentHeld, AGENT_TRAITS, isAgent, builtIn } from '../agents.ts'
import type { Slot } from '../client-schema.ts'
// Loadout and usage display shared by the web app (app/models.tsx, app/agents.tsx) and the TUI.
import { locale, type MsgKey, t, tn } from '../i18n/index.ts'
import {
  configText,
  TYPESAFE_MODEL,
  providerOf,
  type HostSettings,
  type AgentConfig,
  type AgentId,
  type AgentUsage,
  type GateConfig,
  type HostStatus,
  type ModelInfo,
  type Params,
  type Session,
  type SessionEvent,
  type UsageWindow,
  liveEvents,
  toolOn,
} from '../protocol.ts'
import { acpAuth } from './acp.ts'
import { AGENT_NAME, ctxSize, TYPESAFE_NAME, usd, agentName } from './look.ts'
import { type Call } from './move.ts'
import { labOn } from './scope.ts'
import type { HostState } from './types.ts'

// One loadout slot: a model of one agent with its effort and fast mode, picked together.
export type { Slot }
export const MAX_SLOTS = 8
export const same = (a: Slot, b: Slot) => a.agent === b.agent && a.model === b.model
// Why an agent runs no new chat on a host, as its status says; null: it does, or no status yet. keep: as unavailable's.
export function agentGap(agent: AgentId, host: string, st: HostStatus | null | undefined, keep?: AgentId) {
  if (!st) return null
  const auth = isAgent(agent) ? st.agents[agent] : acpAuth(host, agent)
  return !toolOn(st, agent)
    ? ('notInstalled' as const)
    : auth.off && agent !== keep
      ? ('off' as const)
      : auth.auth === 'missing'
        ? ('notSignedIn' as const)
        : null
}
// A listing's models as a menu offers them: an agent over ACP that lists none runs its own.
export const offered = (
  agent: AgentId,
  list: { models: ModelInfo[]; error?: string } | null | undefined,
): ModelInfo[] =>
  list && !list.error && !list.models.length && !isAgent(agent)
    ? [{ id: '', name: agentName(agent), efforts: [] }]
    : (list?.models ?? [])
// Why a slot cannot run on this host, or null. Unknown (nothing loaded yet) counts as available. keep: a running chat's
// own agent, which goes on when turned off (only its new chats are refused).
export function unavailable(
  s: Slot,
  host: string,
  st: HostStatus | null | undefined,
  list: { models: ModelInfo[]; error?: string } | null | undefined,
  keep?: AgentId,
): string | null {
  if (!isAgent(s.agent) && !labOn('acp') && s.agent !== keep) return t('loadout.labOff', { lab: t('labs.acp') })
  const gap = agentGap(s.agent, host, st, keep)
  if (gap) return t(`loadout.${gap}`, { agent: agentName(s.agent), host })
  if (list && !list.error && !offered(s.agent, list).some((m) => m.id === s.model))
    return t('loadout.notOffered', { host })
  return null
}
// An AgentConfig as the model menus take it (a Slot, '' the agent's default model) and back: a setting's agent is a
// built-in one.
export const slotOf = ({ agent, model, effort, fast }: AgentConfig | Slot): Slot => ({
  agent,
  model: model ?? '',
  ...(effort && { effort }),
  ...(fast && { fast }),
})
export const configOf = ({ agent, model, effort, fast }: Slot): AgentConfig => ({
  agent: builtIn(agent),
  ...(model && { model }),
  ...(effort && { effort }),
  ...(fast && { fast }),
})
// Only the slot's own keys; no empty effort, no fast: false.
export const normalize = (l: Slot[]): Slot[] =>
  l.map((s) => ({
    agent: s.agent,
    model: s.model,
    ...(s.effort && { effort: s.effort }),
    ...(s.fast && { fast: true }),
  }))

// Picking s in a chat, as session.configure's params.
const switchBy = (c: Pick<Session, 'id' | 'agent'>, s: Slot): Params<'session.configure'> => ({
  session: c.id,
  ...(s.agent !== c.agent && { agent: s.agent }),
  model: s.model || null,
  effort: s.effort || null,
  fast: s.fast || null,
})
// What a pick of another agent does in a chat: digest, the chat goes on and the agent gets its condensed transcript;
// newChat, a chat that keeps its agent (a factory or review one, any on a hostd before 0.14.0) is handed to a new one
// (handOff); turn, background or released, the pick waits for that. undefined: the agent has read nothing yet.
export type OtherAgent = 'digest' | 'newChat' | Exclude<AgentHeld, 'kind'>
export function otherAgent(
  h: Pick<HostState, 'switchAgent'> | undefined,
  c: Pick<Session, 'agentOpen' | 'kind' | 'status' | 'bg' | 'limit'>,
): OtherAgent | undefined {
  if (c.agentOpen) return
  if (!h?.switchAgent) return 'newChat'
  const held = agentHeld({ ...c, resuming: !!c.limit?.resuming })
  return held === 'kind' ? 'newChat' : (held ?? 'digest')
}
export const OTHER_AGENT: Record<OtherAgent, MsgKey> = {
  digest: 'models.getsDigest',
  newChat: 'models.newChatHint',
  turn: 'models.afterTurn',
  background: 'models.afterTasks',
  released: 'chat.released',
}
export const agentWaits = (o: OtherAgent | undefined) => !!o && o !== 'digest' && o !== 'newChat'
// What another model of its own agent costs a chat: it reads the whole context again, without the cache. undefined: the
// size is unknown.
export const rereadNote = (c: Pick<Session, 'agent' | 'context'>) =>
  c.context && t('models.reread', { agent: agentName(c.agent), size: ctxSize(c.context.used) })
// A pick in a chat, the app's and the TUI's: in place, or in the new chat it returns.
export async function pickModel(call: Call, h: HostState, c: Session, s: Slot, events?: SessionEvent[]) {
  if (s.agent !== c.agent && otherAgent(h, c) === 'newChat') return handOff(call, h.name, c, s, events)
  await call(h.name, 'session.configure', switchBy(c, s))
}
// Another agent's model for a chat that keeps its agent: a new chat on it holding the whole conversation (session.fork
// at the newest live event, then session.configure while the fork is agentOpen). events: the chat's, if loaded.
// undefined: no event to fork at.
export async function handOff(call: Call, host: string, c: Session, s: Slot, events?: SessionEvent[]) {
  const seq = liveEvents(events ?? (await call(host, 'session.events', { session: c.id, since: 0 }))).at(-1)?.seq
  if (seq === undefined) return
  const f = await call(host, 'session.fork', { session: c.id, seq })
  return call(host, 'session.configure', switchBy(f, s))
}

// A model's name as the host's list for its agent has it; undefined: not listed, or the list not loaded.
export const listedName = (models: readonly { id: string; name: string }[] | undefined, id: string | undefined) =>
  models?.find((m) => m.id === id)?.name
// "Opus 5.5 · high · Fast": the model's listed name (else its id; no model: the agent's default), effort, fast.
export const modelLabel = (s: Slot, models?: { id: string; name: string }[]) =>
  [s.model ? (listedName(models, s.model) ?? s.model) : t('common.default'), s.effort, s.fast && t('models.fast')]
    .filter(Boolean)
    .join(' · ')

// Effort levels from the lowest up: every model menu lists a model's levels in this order. A level not named here goes
// last, in the agent's own order.
const EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const rank = (e: string) => {
  const i = EFFORT_RANK.indexOf(e)
  return i < 0 ? EFFORT_RANK.length : i
}
export const byEffort = (efforts: string[]) => efforts.toSorted((a, b) => rank(a) - rank(b))

// Next effort of the model: its levels in order, then back to the default ("").
export function nextEffort(efforts: string[], cur: string) {
  const all = ['', ...efforts]
  return all[(all.indexOf(cur) + 1) % all.length]!
}

// Usage display.
// A usage window's name ("5-hour", "5-hour · Gemini", "Week · opus"); short: the TUI status line's ("5h", "wk").
export function windowLabel(l: string, short = false) {
  const h5 = t(short ? 'tui.5h' : 'usage.5h'),
    week = t(short ? 'tui.week' : 'usage.week')
  return l === '5h'
    ? h5
    : l === 'month'
      ? t('usage.month')
      : l === 'week'
        ? week
        : l.startsWith('5h:')
          ? `${h5} · ${l.slice(3)}`
          : l.startsWith('week:')
            ? `${week} · ${l.slice(5)}`
            : l
}
// The primary plan windows (the TUI status bar): the bare 5h and week, else the first two (a multi-group plan's first
// group).
export function primaryWindows(ws: UsageWindow[]) {
  const main = ws.filter((w) => w.label === '5h' || w.label === 'week')
  return main.length ? main : ws.slice(0, 2)
}
// The rail's two columns, always the 5-hour window then the week. A missing one is null, so every agent lines up.
// Neither kind: the primary windows, in list order, padded to two.
export function railWindows(ws: UsageWindow[]): (UsageWindow | null)[] {
  const main = primaryWindows(ws)
  const pick = (k: '5h' | 'week') => main.find((w) => w.label === k || w.label.startsWith(`${k}:`)) ?? null
  const five = pick('5h'),
    week = pick('week')
  if (five || week) return [five, week]
  return [main[0] ?? null, main[1] ?? null]
}
// A window's length by its label, in its units: the hours of "5h", the days of a week; null: not known.
const SPANS: Record<string, { n: number; ms: number; unit: 'h' | 'd' }> = {
  '5h': { n: 5, ms: 5 * 3_600_000, unit: 'h' },
  week: { n: 7, ms: 7 * 86_400_000, unit: 'd' },
}
const windowSpan = (l: string) => SPANS[l.startsWith('5h') ? '5h' : l.startsWith('week') ? 'week' : l] ?? null
// A gauge's tick count (the TUI's limit rows): a window's hours, 3 ticks each, or days, 2 each;
// else BAR_TICKS.
const PER = { h: 3, d: 2 }
const BAR_TICKS = 20
export function windowTicks(l: string) {
  const s = windowSpan(l)
  return s ? s.n * PER[s.unit] : BAR_TICKS
}
// A position's heat (p, a percent) by its gauge's warn and err thresholds: 0 (fg) until warn-15, to 1 (warn) at warn,
// to 2 (err) at err.
export function heatAt(p: number, [warn, err]: readonly [number, number]) {
  if (p < warn - 15) return 0
  if (p < warn) return (p - (warn - 15)) / 15
  return p < err ? 1 + (p - warn) / (err - warn) : 2
}
// A gauge's n ticks at pct: lit up to pct, the one pct falls inside half lit (a pct not finite: none lit). Each tick's
// heat is its own position's (at: the gauge kind's thresholds). mark (0..1): the one tick it falls on, the accent.
type Tick = { on: boolean; half: boolean; heat: number; mark: boolean }
export function gaugeTicks(pct: number | null, n: number, at: readonly [number, number], mark?: number | null): Tick[] {
  const lit = ((pct !== null && Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0) / 100) * n,
    full = Math.floor(lit),
    m = mark == null ? -1 : Math.min(n - 1, Math.floor(Math.max(0, mark) * n))
  return Array.from({ length: n }, (_, k) => ({
    on: k < full,
    half: k === full && lit > full,
    heat: heatAt(((k + 0.5) / n) * 100, at),
    mark: k === m,
  }))
}
// The share of the window passed, 0..1; null without its reset or its length.
function windowPace(w: UsageWindow, now = Date.now()) {
  const s = windowSpan(w.label)
  return s && w.resetsAt ? Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / s.ms)) : null
}
// A window's state against its time: spent, used ahead of the time passed, else null.
function paceState(w: UsageWindow, now = Date.now()): 'done' | 'ahead' | null {
  if (w.status === 'rejected' || (w.usedPercent ?? 0) >= 100) return 'done'
  const p = windowPace(w, now)
  return p !== null && (w.usedPercent ?? 0) > p * 100 ? 'ahead' : null
}
// Its colour: red when spent, warn when ahead.
export const limitLevel = (w: UsageWindow, now = Date.now()) => {
  const s = paceState(w, now)
  return s === 'done' ? 'err' : s === 'ahead' ? 'warn' : ''
}
// A plan window's fill and elapsed marker on the same 0–100 scale.
export function limitScale(w: UsageWindow, now: number) {
  const state = paceState(w, now)
  const pace = windowPace(w, now)
  return {
    used: state === 'done' ? 100 : w.usedPercent === null ? null : Math.min(100, Math.max(0, w.usedPercent)),
    mark: pace === null ? null : pace * 100,
    state,
  }
}
// The line under a window's meter: the limit hit, use ahead of the time passed, or the time passed.
export function paceText(w: UsageWindow, now = Date.now()) {
  const s = windowSpan(w.label),
    p = windowPace(w, now),
    st = paceState(w, now)
  if (st === 'done') return t('usage.exhausted')
  if (!s || p === null) return ''
  if (st === 'ahead') return t('usage.ahead')
  return tn(s.unit === 'h' ? 'usage.passedH' : 'usage.passedD', Math.floor(p * s.n), { of: s.n })
}
// The line for usage without windows: its error, but "after a reply" for none or the plan limits not read yet
// (adapters/claude.ts says "plan limits unavailable" until a turn brings them).
export const usageNote = (u: AgentUsage) =>
  !u.error || u.error === 'plan limits unavailable' ? t('usage.afterReply') : u.error
// Local time; relative under a day.
export function resetText(at: number, now = Date.now()) {
  const d = at - now
  if (d < 0) return t('usage.resetsPast')
  if (d < 86_400_000) {
    const rtf = new Intl.RelativeTimeFormat(locale(), { style: 'short' })
    return t('usage.resets', {
      when:
        d < 3_600_000
          ? rtf.format(Math.max(1, Math.round(d / 60_000)), 'minute')
          : rtf.format(Math.round(d / 3_600_000), 'hour'),
    })
  }
  return t('usage.resets', {
    when: new Date(at).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }),
  })
}
const money = (x: number, currency = 'USD') =>
  new Intl.NumberFormat(locale(), { style: 'currency', currency }).format(x)
export function creditsText(c: NonNullable<AgentUsage['credits']>) {
  if (c.unlimited) return t('usage.unlimited')
  // a month's spend with no cap (a codex gateway's), before codex's balance: in its currency, else in credits
  if (c.limit === null && c.source === 'codex')
    return t('usage.usedNoLimit', {
      used: c.currency ? money(c.used ?? 0, c.currency) : t('usage.creditsN', { n: c.used ?? 0 }),
    })
  if (isAgent(c.source) && AGENT_TRAITS[c.source].balance) return t('usage.balance', { n: c.balance ?? '0' })
  if (c.source === 'openrouter')
    return c.limit != null
      ? t('usage.remaining', { left: money(Number(c.balance ?? 0)), limit: money(c.limit) })
      : t('usage.usedNoLimit', { used: money(c.used ?? 0) })
  return t('usage.extra', {
    used: money(c.used ?? 0, c.currency ?? 'USD'),
    limit: c.limit != null ? money(c.limit, c.currency ?? 'USD') : '—',
  })
}
// An API key's spend (AgentUsage.spent): the 30 days' sum, the strip's foot under it, and the one-line form.
export function spentText(s: NonNullable<AgentUsage['spent']>) {
  const tail = s.unpriced ? ` · ${t('report.unpriced')}` : ''
  return {
    month: usd(s.month),
    foot: `${t('ctx.spent30')} · ${t('ctx.spent24', { n: usd(s.day) })}${tail}`,
    line: t('usage.spent', { n: usd(s.month) }) + tail,
  }
}

// The host's own TypeSafe entry and its provider with defaults; patch: a change of the entry.
export const typesafeOf = (hs: HostSettings) => {
  const own = hs.decision?.typesafe
  return {
    own,
    provider: providerOf(own && { typesafe: own }, 'typesafe')!,
    patch: (p: Record<string, unknown> | null) => ({ decision: { typesafe: p } }),
  }
}
// An agent's or a gate's config as words: "claude opus high fast", "TypeSafe (<model>)" (typesafe: the host's model,
// decisionOf's), "<provider> (<model>)", off when none or false.
export const configLabel = (c: AgentConfig | GateConfig | false | null | undefined, typesafe = TYPESAFE_MODEL) =>
  !c
    ? t('factory.modelOff')
    : c.agent === 'typesafe'
      ? `${TYPESAFE_NAME} (${c.model ?? typesafe})`
      : isAgent(c.agent)
        ? configName({ ...c, agent: c.agent }) // the spread narrows agent past the providers
        : c.model
          ? `${c.agent} (${c.model})`
          : c.agent
// An agent's config as its words (protocol.ts configText) with the agent's name in place of its id.
export const configName = (c: AgentConfig) => configText({ ...c, agent: AGENT_NAME[c.agent] })
// A gate's pick (protocol.ts GateConfig): Off and TypeSafe above claude's models, never an agent with tools; claude:
// cur as claude's model menus take it, null when it is off or TypeSafe. The app's GateMenu and the TUI's gatePick.
export const gateHead = <R>(
  cur: GateConfig | false | null | undefined,
  typesafe: string | undefined,
  set: (c: GateConfig | null) => R,
) => [
  { id: 'off', label: configLabel(null), checked: !cur, pick: () => set(null) },
  {
    id: 'typesafe',
    label: configLabel({ agent: 'typesafe' }, typesafe),
    checked: !!cur && cur.agent === 'typesafe',
    pick: () => set(cur && cur.agent === 'typesafe' ? cur : { agent: 'typesafe' }),
  },
]
export const gateClaude = (cur: GateConfig | false | null | undefined): AgentConfig | null =>
  cur && cur.agent === 'claude' ? { ...cur, agent: cur.agent } : null
