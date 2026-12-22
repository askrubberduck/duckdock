// A factory journal row (FactoryLog) in words, the same in the app's log and the TUI's log box: its time, its key (#run
// past the first), then segments, each its text and role ('text': the plain colour). The words read hostd's reasons
// (factory-*.ts); a reason none of them names reads as a move: from → to  reason · by who. A project's
// events (FactoryEvent: halt, release, provider) read the same, no key; unattended merges both for the foreman's feed.
import { t } from '../i18n/index.ts'
import { type FactoryEvent, type FactoryLog, type FactoryLogCode, hasPr, baseOf } from '../protocol.ts'
import { byText, HUMAN_FACTS, pathText, reworkOf, verdictOf } from './lane.ts'
import {
  CRITERION_LOOK,
  FACTORY_LOOK,
  placeLook,
  placeWord as word,
  REWORK_GLYPH,
  REWORK_ROLE,
  WAIT_GLYPH,
  type Role,
} from './look.ts'

export type Seg = [string, Role | 'text']

export function logLine(l: FactoryLog): { at: number; key: string; segs: Seg[] } {
  const by = byText(l.by, l.p),
    r = l.reason === 'by the human' && by ? '' : (l.reason ?? '') // the human's move: its by says it
  const tail = (why = r): Seg[] => [
    ...(why ? [[`  ${why}`, 'muted'] satisfies Seg] : []),
    ...(by ? [[` · ${t('factory.journal.by', { who: by })}`, 'muted'] satisfies Seg] : []),
  ]
  const segs = ((): Seg[] => {
    let m: RegExpExecArray | null
    // an agent's follow-up, proposed from its run
    if (!l.from && (m = /^from (\S+) run \d+$/.exec(r)))
      return [[`└ ${t('factory.journal.followUp', { key: m[1]! })}`, 'muted']]
    // put on by the human: you → its state
    if (!l.from && l.by === 'the human')
      return [
        [`${t('factory.by.human')} → `, 'muted'],
        [word(l.to), placeLook(l.to).role],
        ...(r ? [[`  ${r}`, 'muted'] satisfies Seg] : []),
      ]
    if (!l.from) return [[`${t('factory.journal.in')} → `, 'muted'], [word(l.to), placeLook(l.to).role], ...tail()]
    if ((m = /^provider (.+) out$/.exec(r)))
      return [[`⚠ ${t('factory.journal.out', { who: m[1]! })}`, 'warn'], ...tail('')]
    if ((m = /^provider: ([\s\S]*); waiting$/.exec(r)))
      return [[`${WAIT_GLYPH} ${t('factory.journal.wait')}`, 'warn'], ...tail(m[1]!.replace(/\s+/g, ' '))]
    if (r === 'question asked') return [[`? ${t('factory.journal.asked')}`, 'warn'], ...tail('')]
    if ((m = /^question (answered|declined|withdrawn) after (\d+)m$/.exec(r)))
      return [
        [t(`factory.journal.${m[1] as 'answered' | 'declined' | 'withdrawn'}`, { m: m[2]! }), 'muted'],
        ...tail(''),
      ]
    // a merge wait (factory-release mergeStep): its fact, gh's merge failed, or its facts unread (a ticket, reviews)
    if (l.from && l.from === l.to && hasPr(l.to) && (m = /^waits for ([\s\S]*)$|^(failed|waits): ([\s\S]*)$/.exec(r)))
      return m[1] !== undefined
        ? [[`${WAIT_GLYPH} ${t('factory.journal.waitsFor', { what: m[1] })}`, 'warn'], ...tail('')]
        : [
            [
              `${WAIT_GLYPH} ${t(m[2] === 'failed' ? 'factory.journal.mergeFailed' : 'factory.journal.mergeWaits')}`,
              'warn',
            ],
            ...tail(m[3]!),
          ]
    if (l.code === 'released')
      return [[`● ${t('factory.journal.released', { tag: r.split(' ')[2]! })}`, 'gh-done'], ...tail('')]
    const sha =
      /^merged by rule at ([0-9a-f]{7,40})$/.exec(r)?.[1]
      ?? (baseOf(l.to) === 'window' && !(l.from && baseOf(l.from) === 'window') ? r : null)
    if (sha != null)
      return [
        [
          `${FACTORY_LOOK.window.glyph} ${sha ? t('factory.journal.merged', { sha: sha.slice(0, 12) }) : word('window')}`,
          'gh-done',
        ],
        ...tail(''),
      ]
    if ((m = /^(review|check) failed:? ?/.exec(r)))
      return [
        [`${CRITERION_LOOK.fail.glyph} `, 'err'],
        [t(m[1] === 'review' ? 'factory.journal.reviewFailed' : 'factory.journal.checkFailed'), 'err'],
        ...tail(r.slice(m[0].length)),
      ]
    const back = reworkOf(l)
    if (back) return [[`${REWORK_GLYPH} ${t(`factory.path.back.${back}`)}`, REWORK_ROLE[back]], ...tail()]
    const v = verdictOf(l)
    if (v) {
      const { glyph, role } = CRITERION_LOOK[v === 'kill' || v === 'clarify' ? 'fail' : 'pass'],
        rule = !!l.by?.startsWith('rule ')
      return [
        // a rule's go: the rule's (») ; else the gate's verdict, ✓ or ✕
        [rule ? `» ${t('factory.ways.auto')} · ` : `${glyph} `, role],
        [pathText({ kind: 'gate', mark: 'd', gate: v, ...(by && { by }) }, () => t('factory.term.st.gate')), role],
        // pathText says who; a rule's reason (goByRule) says it again
        ...(r && l.code !== 'goByRule' ? [[`  ${r}`, 'muted'] satisfies Seg] : []),
      ]
    }
    if (l.to === 'pr' && !(l.from && baseOf(l.from) === 'pr') && /^https?:\/\//.test(r))
      return [[`${FACTORY_LOOK.pr.glyph} ${t('factory.journal.pr')}`, FACTORY_LOOK.pr.role], ...tail()]
    // it waits for the human: why
    if (l.to === 'hold' && l.from !== l.to)
      return [
        [`! ${t('factory.journal.needs')}${r ? ': ' : ''}`, 'accent'],
        ...(r ? [[r, 'accent'] satisfies Seg] : []),
      ]
    if (l.from === l.to)
      return [[`${word(l.to)} ·`, 'muted'], ...(r ? [[` ${r}`, 'text'] satisfies Seg] : []), ...tail('')]
    return [[`${word(l.from)} → `, 'muted'], [word(l.to), placeLook(l.to).role], ...tail()]
  })()
  return { at: l.ts, key: l.run > 1 ? `${l.key}#${l.run}` : l.key, segs }
}

type Line = ReturnType<typeof logLine>
function eventLine(e: FactoryEvent): Line {
  const x = e.text ?? '',
    by = byText(e.by, null)
  const segs = ((): Seg[] => {
    switch (e.what) {
      case 'halt':
        return [[`■ ${t('factory.journal.halt', { who: by })}`, 'err']]
      case 'resume':
        return [[`● ${t('factory.journal.resume')}`, 'ok']]
      case 'candidate':
        return [[`◉ ${t('factory.journal.candidate', { sha: x })}`, 'text']]
      case 'wait': {
        const w = /^waits for ([\s\S]*)$/.exec(x)?.[1]
        return [
          [
            `${WAIT_GLYPH} ${w ? t('factory.journal.waitsFor', { what: w }) : x}`,
            w?.startsWith('R5') ? 'gh-attention' : 'muted',
          ],
        ]
      }
      case 'signed':
        return [[t('factory.journal.signed', { sha: x.slice(0, 12) }), 'text']]
      case 'signed-other':
        return [[t('factory.journal.signedOther', { sha: x.slice(0, 12) }), 'warn']]
      case 'probe':
        return [[`┆ ${t('factory.journal.probe', { who: x })}`, 'warn']]
      case 'back':
        return [
          [`● ${t('factory.journal.back', { who: x })}`, 'ok'],
          ...(by ? [[` · ${t('factory.journal.by', { who: by })}`, 'muted'] satisfies Seg] : []),
        ]
    }
  })()
  return { at: e.ts, key: '', segs }
}
// A journal row's and an event's own id (a key: what changed between two reads, motion.ts).
export const logId = (l: FactoryLog) => `${l.key}/${l.run}/${l.ts}/${l.to}/${l.reason ?? ''}`
export const eventId = (e: FactoryEvent) => `${e.project}/${e.ts}/${e.what}/${e.text ?? ''}`
// What the line did without the human, newest first: no act of the human's, and no stop that asks for one (the feed has
// it above). id: the row's own, a key; p: its project.
const UNATTENDED = 8
const TO_HUMAN: readonly unknown[] = ['questionAsked', 'toHuman', 'forHuman'] satisfies FactoryLogCode[]
const asksHuman = (l: FactoryLog) =>
  l.to === 'hold' || TO_HUMAN.includes(l.code) || (!!l.code && HUMAN_FACTS.includes(l.code.slice(0, 2)))
export const unattended = <P extends { host: string; log: FactoryLog[]; events: FactoryEvent[] }>(
  projects: readonly P[],
): (Line & { id: string; p: P })[] =>
  projects
    .flatMap((p) => [
      ...p.log
        .filter((l) => l.by !== 'the human' && !asksHuman(l))
        .map((l) => ({ ...logLine(l), id: `${p.host}/${l.project}/${logId(l)}`, p })),
      ...p.events
        .filter((e) => e.by !== 'the human' && !(e.what === 'wait' && e.text?.startsWith('waits for R5')))
        .map((e) => ({ ...eventLine(e), id: `${p.host}/${eventId(e)}`, p })),
    ])
    .toSorted((a, b) => b.at - a.at)
    .slice(0, UNATTENDED)
