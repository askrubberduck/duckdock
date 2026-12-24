import {
  FACTORY_CLASS,
  isStep,
  lineOf,
  LINE,
  nameOf,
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
import { limitsOf, lineFacts, mayRise, type Reads } from './factory-policy-line.ts'
import { readOf, type FactoryConfig, type Kinds } from './factory-policy.ts'
import { classByOf } from './factory-store.ts'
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
    risk: 0,
    diff: null,
    went: null,
  }
}

// Where an item goes on its line, as the engine reads it now.
export function pathView(
  key: string,
  r: Reads,
  onLine: boolean,
  c: FactoryConfig,
  line: readonly StepRow[] = LINE,
  went: Went & { said: Said } = { verdict: null, checkFailed: false, said: { check: null, review: null, own: [] } },
): NonNullable<FactoryLineView['item']> {
  const at = placeOf(r),
    { maxUsd, maxTurns, reviewers } = limitsOf(r, c),
    up = mayRise(r, c),
    facts = lineFacts(r, c),
    about = facts.about && { ...facts.about, yet: { ...facts.about.yet, class: up ? [up] : [] } },
    stands = isStep(at) ? at : r.step,
    marks = pathMarks(line, { ...r, step: stands }, { ...facts, ...went })
  return {
    key,
    at: onLine ? at : null,
    kind: r.kind,
    source: r.source,
    class: r.class ?? FACTORY_CLASS,
    classBy: classByOf(r) ?? 'default',
    limits: { maxUsd, maxTurns, reviewers },
    steps: pathOf(line, { ...facts, ...(about && { about }), more: !!up }, stands).map((s, n) => ({
      ...s,
      ...(line[n]!.title && { title: line[n]!.title }),
      ...(line[n]!.only && { when: line[n]!.only }),
      ...((s.is === 'yes' || (s.is === 'unknown' && marks[n]!.mark === 'failed')) && marks[n]),
    })),
  }
}

// Each ticket on its line, for factory.line without a key.
export const waysView = (
  rows: readonly { r: Reads; line: readonly StepRow[]; went: Went & { said: Said } }[],
  c: FactoryConfig,
) =>
  rows.map(({ r, line, went }) => ({
    key: r.key,
    steps: pathView(r.key, r, true, c, line, went).steps,
  }))
