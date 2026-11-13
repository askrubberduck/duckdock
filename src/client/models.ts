import { AGENT_TRAITS } from '../agents.ts'
import type { Slot } from '../client-schema.ts'
// Loadout and usage display shared by the web app (app/models.tsx, app/agents.tsx) and the TUI.
import { locale, t } from '../i18n/index.ts'
import {
  AGENTS,
  configText,
  TYPESAFE_MODEL,
  type AgentConfig,
  type AgentKind,
  type AgentUsage,
  midTurn,
  type GateConfig,
  type HostSettings,
  type SessionStatus,
} from '../protocol.ts'

// One loadout slot: a model of one agent with its effort and fast mode, picked together.
export type { Slot }
export const MAX_SLOTS = 8
export const same = (a: Slot, b: Slot) => a.agent === b.agent && a.model === b.model
// An AgentConfig as the model menus take it (a Slot, '' the agent's default model) and back.
export const slotOf = ({ agent, model, effort, fast }: AgentConfig): Slot => ({
  agent,
  model: model ?? '',
  ...(effort && { effort }),
  ...(fast && { fast }),
})
export const configOf = ({ agent, model, effort, fast }: Slot): AgentConfig => ({
  agent,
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

// Seeding waits for local, unless there is no local host row: then any connected host seeds.
export const canSeed = (hosts: { name: string; connected: boolean }[]) =>
  hosts.some((h) => h.connected) && (hosts.find((h) => h.name === 'local')?.connected ?? true)
// First run: the hosts' models (local first; claude, codex, opencode), deduplicated, at most MAX_SLOTS,
// each with its host's effort. Seeded once.
export function seedLoadout(hosts: { name: string; settings: HostSettings }[]): Slot[] {
  const out: Slot[] = []
  for (const h of [...hosts].sort((a, b) => Number(b.name === 'local') - Number(a.name === 'local'))) {
    for (const agent of AGENTS) {
      const s = h.settings.agents?.[agent]
      const model = s?.model
      if (!model || out.some((x) => same(x, { agent, model }))) continue
      out.push({ agent, model, ...(s?.effort && { effort: s.effort }) })
    }
  }
  return out.slice(0, MAX_SLOTS)
}

// Picking s in a running chat: its own agent switches in place (session.configure); another agent continues
// in a new chat (session.handoff), which hostd refuses mid-turn.
export const switchBy = (agent: AgentKind, status: SessionStatus, s: Slot): 'configure' | 'handoff' | 'busy' =>
  s.agent === agent ? 'configure' : midTurn(status) ? 'busy' : 'handoff'

// "Opus 5.5 · high · Fast": the model's listed name (else its id; no model: the agent's default), effort, fast.
export const modelLabel = (s: Slot, models?: { id: string; name: string }[]) =>
  [
    s.model ? (models?.find((m) => m.id === s.model)?.name ?? s.model) : t('common.default'),
    s.effort,
    s.fast && t('models.fast'),
  ]
    .filter(Boolean)
    .join(' · ')

type Listed = { id: string; isDefault?: boolean; efforts: string[] }
// A model's effort levels in a listing (model '': the default one's); undefined: not listed.
const effortsOf = (models: Listed[], model: string) =>
  models.find((m) => (model ? m.id === model : m.isDefault))?.efforts
// The effort is one the listed model lacks (an unlisted model keeps it: the CLI's to judge).
export const effortLost = (models: Listed[], model: string, effort?: string) =>
  !!effort && !(effortsOf(models, model)?.includes(effort) ?? true)
// Next effort of the model: its levels in order, then back to the default ("").
export function nextEffort(efforts: string[], cur: string) {
  const all = ['', ...efforts]
  return all[(all.indexOf(cur) + 1) % all.length]!
}

// Usage display.
// A usage window's name ("5-hour", "Week · opus"); short: the TUI status line's ("5h", "wk").
export function windowLabel(l: string, short = false) {
  const week = t(short ? 'tui.week' : 'usage.week')
  return l === '5h'
    ? t(short ? 'tui.5h' : 'usage.5h')
    : l === 'week'
      ? week
      : l.startsWith('week:')
        ? `${week} · ${l.slice(5)}`
        : l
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
  if (c.source === 'codex') return t('usage.balance', { n: c.balance ?? '0' })
  if (c.source === 'openrouter')
    return c.limit != null
      ? t('usage.remaining', { left: money(Number(c.balance ?? 0)), limit: money(c.limit) })
      : t('usage.usedNoLimit', { used: money(c.used ?? 0) })
  return t('usage.extra', {
    used: money(c.used ?? 0, c.currency ?? 'USD'),
    limit: c.limit != null ? money(c.limit, c.currency ?? 'USD') : '—',
  })
}

// An agent's or a gate's config as words: "claude opus high fast", "TypeSafe (<model>)" (typesafe: the host's model,
// HostSettings.typesafe, else TYPESAFE_MODEL), off when none or false.
export const configLabel = (c: AgentConfig | GateConfig | false | null | undefined, typesafe = TYPESAFE_MODEL) =>
  !c ? t('factory.modelOff') : c.agent === 'typesafe' ? `TypeSafe (${c.model ?? typesafe})` : configText(c)
// The factory line menu's watch and decide choices: off (null), typesafe, the loadout's claude models (none there: the
// aliases), and cur when it is none of those.
export function gateChoices(slots: Slot[], cur?: GateConfig | false, typesafe?: string) {
  const claude = [...new Set(slots.filter((s) => AGENT_TRAITS[s.agent].decides).map((s) => s.model))]
  const xs: (GateConfig | null)[] = [
    null,
    { agent: 'typesafe' },
    ...(claude.length ? claude : ['opus', 'sonnet', 'haiku']).map((model) => ({ agent: 'claude' as const, model })),
  ]
  if (cur && !xs.some((x) => configLabel(x, typesafe) === configLabel(cur, typesafe))) xs.push(cur)
  return xs.map((value) => ({ value, label: configLabel(value, typesafe) }))
}
