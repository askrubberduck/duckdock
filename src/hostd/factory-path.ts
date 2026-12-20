import {
  atGate,
  FACTORY_CLASS,
  isStep,
  lineOf,
  LINE,
  nameOf,
  notStarted,
  pathMarks,
  pathOf,
  placeOf,
  spendsAt,
  standingAt,
  type FactoryLineView,
  type SettingsView,
  type StepRow,
  type Said,
  type Went,
} from '../protocol.ts'
import type { TicketView } from '../tickets.ts'
import { autopassOf, limitsOf, lineFacts, mayRise, ruledOf, rulesOn, type Reads } from './factory-policy-rules.ts'
import { readOf, type FactoryConfig, type Kinds } from './factory-policy.ts'
import { effective } from './settings-layers.ts'

// factory.line, pure, hostd's and the mock's: the line as a project's settings make it, with what is wrong with them.
// A file that is not trusted as it stands sets nothing of the line; its errors are told all the same, as if it were.
export function lineView(v: SettingsView): FactoryLineView {
  const state = v.trust?.state,
    broken = state === 'trusted' && !!v.error, // the factory runs on none of the settings then
    held = (state === 'untrusted' || state === 'changed') && v.file,
    f = broken ? undefined : v.effective.factory,
    own = f && lineOf(v.effective),
    next = held ? effective(v.host, held, v.local, v.app, v.originChanged ? undefined : v.repo) : null,
    // what does not parse stays as written (EffectiveSettings.lineError): nothing reads it
    read = held && (v.fileLineError ?? (v.effective.lineError || !next?.factory ? null : lineOf(next).error)),
    errors = [v.error, own?.error, read].filter((x) => !!x) as string[]
  const from = (k: string) => v.from?.[`factory.${k}`] ?? 'built-in',
    line = own?.line ?? []
  return {
    on: !!f,
    ...((state === 'untrusted' || state === 'changed') && { file: state }),
    errors: [...new Set(errors)],
    ...(v.warning && { warning: v.warning, ...(/\w\.factory\b/.test(v.warning) && { ignored: true as const }) }),
    steps: line.map((s, i) => ({
      id: s.id,
      type: s.type,
      ...(s.title && { title: s.title }),
      from: from(`steps.${nameOf(s.id)}`),
      ...(s.off && { off: true as const }),
      ...(s.when && { needs: s.when }),
      ...(s.only && { when: s.only }),
      ...(s.minutes !== undefined && { minutes: s.minutes }),
      outcomes: s.outcomes.map((id) => ({
        id,
        to: s.on && Object.hasOwn(s.on, id) ? s.on[id]!.to : line[i + 1]!.id,
        ...(spendsAt(line, s.id, id) && { spends: true as const }),
      })),
    })),
    rules: ((own?.error ? null : f?.rules) ?? []).map((x) => ({ ...x, from: from('rules') })),
    hooks: ((own?.error ? null : f?.hooks) ?? []).map((x) => ({ ...x, from: from('hooks') })),
  }
}

// A ticket that is not on the line, as it would come to it: by the intake of its status, else by the human.
export const ticketReads = (v: TicketView, kinds: Kinds, c: FactoryConfig): Reads => {
  const { kind, done, labels, parent, priority } = readOf(kinds, v),
    { state } = v.ticket
  return {
    ...standingAt('proposed'),
    key: v.ticket.key,
    hold: 0,
    kind,
    done,
    labels,
    parent,
    priority,
    source: c.intake?.status?.toLowerCase() === state.toLowerCase() ? `tracker:${state}` : 'human',
    class: null,
    class_by: null,
    max_usd: null,
    max_turns: null,
    reviewers: null,
    risk: 0,
    plan: null,
    diff: null,
    went: null,
    rules: null,
  }
}

// Where an item goes on its line, as the engine reads it now: what is at the gate under the rules as they would set
// it, any other as it stands. cap: what may hold back a rule with go (autopassOf).
export function pathView(
  key: string,
  now: Reads,
  onLine: boolean,
  c: FactoryConfig,
  cap: { paused: boolean; weekSpent: () => number },
  line: readonly StepRow[] = LINE,
  went: Went & { said: Said } = { verdict: null, checkFailed: false, said: { check: null, review: null, own: [] } },
): NonNullable<FactoryLineView['item']> {
  const at = placeOf(now),
    gate = notStarted(at),
    anew = atGate(at),
    r = anew && now.class_by === 'rule' ? { ...now, class: null, class_by: null } : now, // as hostd reads it there
    { set, go, rules } = rulesOn(r, c, gate),
    i = anew ? ruledOf(r, set) : r,
    { maxUsd, maxTurns, reviewers } = limitsOf(i, c),
    pass = anew && go !== null ? autopassOf(r, c, cap.paused, cap.weekSpent) : null,
    up = mayRise(i, c),
    facts = lineFacts(i, c),
    about = facts.about && { ...facts.about, yet: { ...facts.about.yet, class: up.classes } },
    stands = isStep(at) ? at : r.step,
    marks = pathMarks(line, { ...r, step: stands }, { ...facts, ...went })
  return {
    key,
    at: onLine ? at : null,
    kind: r.kind,
    source: r.source,
    class: i.class ?? FACTORY_CLASS,
    classBy: anew && set.class ? 'rule' : (r.class_by ?? 'default'),
    limits: { maxUsd, maxTurns, reviewers },
    ...(anew && set.rank && { rank: set.rank }),
    ...(pass && go !== null && { go, ...('why' in pass && { waits: pass.why }) }),
    rules,
    steps: pathOf(line, { ...facts, ...(about && { about }), more: up.seats }, stands).map((s, n) => ({
      ...s,
      ...(line[n]!.title && { title: line[n]!.title }),
      ...(line[n]!.only && { when: line[n]!.only }),
      ...((s.is === 'yes' || (s.is === 'unknown' && marks[n]!.mark === 'failed')) && marks[n]),
    })),
  }
}

// Each ticket on its line, for factory.line without a key. Its steps read no cap of a rule with go.
export const waysView = (
  rows: readonly { r: Reads; line: readonly StepRow[]; went: Went & { said: Said } }[],
  c: FactoryConfig,
) =>
  rows.map(({ r, line, went }) => ({
    key: r.key,
    steps: pathView(r.key, r, true, c, { paused: true, weekSpent: () => 0 }, line, went).steps,
  }))
