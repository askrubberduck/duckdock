// A factory journal row (FactoryLog) in words, the same in the app's log and the TUI's log box: its time, its key (#run
// past the first), then segments, each its text and role ('text': the plain colour). The words read hostd's reasons
// (factory-line, factory-release); a reason none of them names reads as a move: from → to  reason · by who.
import { t } from '../i18n/index.ts'
import type { FactoryLog, FactoryState } from '../protocol.ts'
import { byText, pathText, reworkOf, verdictOf } from './lane.ts'
import { CRITERION_LOOK, FACTORY_LOOK, REWORK_GLYPH, REWORK_ROLE, WAIT_GLYPH, type Role } from './look.ts'

type Seg = [string, Role | 'text']
const word = (s: FactoryState) => t(`factory.state.${s}`)

export function logLine(l: FactoryLog): { at: number; key: string; segs: Seg[] } {
  const by = byText(l.by, l.p),
    r = l.reason === 'by the human' && by ? '' : (l.reason ?? '') // the human's move: its by says it
  const tail = (why = r): Seg[] => [
    ...(why ? [[`  ${why}`, 'dim'] satisfies Seg] : []),
    ...(by ? [[` · ${t('factory.journal.by', { who: by })}`, 'dim'] satisfies Seg] : []),
  ]
  const segs = ((): Seg[] => {
    if (!l.from) return [[`${t('factory.journal.in')} → `, 'dim'], [word(l.to), FACTORY_LOOK[l.to].role], ...tail()]
    let m: RegExpExecArray | null
    if ((m = /^provider (.+) out$/.exec(r)))
      return [[`⚠ ${t('factory.journal.out', { who: m[1]! })}`, 'warn'], ...tail('')]
    if ((m = /^provider: ([\s\S]*); waiting$/.exec(r)))
      return [[`${WAIT_GLYPH} ${t('factory.journal.wait')}`, 'warn'], ...tail(m[1]!.replace(/\s+/g, ' '))]
    if (r === 'question asked') return [[`? ${t('factory.journal.asked')}`, 'warn'], ...tail('')]
    if ((m = /^question (answered|declined) after (\d+)m$/.exec(r)))
      return [[t(`factory.journal.${m[1] as 'answered' | 'declined'}`, { m: m[2]! }), 'dim'], ...tail('')]
    if ((m = /^released in (\S+)/.exec(r)))
      return [[`● ${t('factory.journal.released', { tag: m[1]! })}`, 'gh-done'], ...tail('')]
    const sha =
      /^merged by rule at ([0-9a-f]{7,40})$/.exec(r)?.[1] ?? (l.to === 'merged' && l.from !== 'merged' ? r : null)
    if (sha != null)
      return [
        [
          `${FACTORY_LOOK.merged.glyph} ${sha ? t('factory.journal.merged', { sha: sha.slice(0, 12) }) : word('merged')}`,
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
      const { glyph, role } = CRITERION_LOOK[v === 'kill' || v === 'clarify' ? 'fail' : 'pass']
      return [
        [`${glyph} `, role],
        [pathText({ kind: 'gate', mark: 'd', gate: v, ...(by && { by }) }), role],
        // pathText says who; a rule's reason (go by rule N) says it again
        ...(r && !r.startsWith('go by rule ') ? [[`  ${r}`, 'dim'] satisfies Seg] : []),
      ]
    }
    if (l.to === 'pr' && l.from !== 'pr' && /^https?:\/\//.test(r))
      return [[`${FACTORY_LOOK.pr.glyph} ${t('factory.journal.pr')}`, FACTORY_LOOK.pr.role], ...tail()]
    if (l.from === l.to)
      return [[`${word(l.to)} ·`, 'dim'], ...(r ? [[` ${r}`, 'text'] satisfies Seg] : []), ...tail('')]
    return [[`${word(l.from)} → `, 'dim'], [word(l.to), FACTORY_LOOK[l.to].role], ...tail()]
  })()
  return { at: l.ts, key: l.run > 1 ? `${l.key}#${l.run}` : l.key, segs }
}
