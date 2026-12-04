import { kindName, t } from '../i18n/index.ts'
// The readiness card's words (protocol.ts FactoryReady), the app's and the TUI's alike: a fact's label and its detail
// or what to fix in the ticket (open blockers: what it waits for, nothing to fix), the gate's judgment, the prompt's
// parts (the factory's and the ticket's), and the line's settings as tags.
import type { FactoryFact, FactoryJudgment, FactoryReady, FactoryReadyRow, FactoryState } from '../protocol.ts'
import { AGENT_NAME } from './look.ts'
import { configName } from './models.ts'

export function factText(f: FactoryFact): { label: string; text: string } {
  if (f.id === 'tracker' || f.id === 'factory') return { label: t(`factory.ready.${f.id}`), text: f.detail }
  if (f.id === 'epic')
    return { label: t('factory.ready.notEpic'), text: f.ok ? '' : t('factory.ready.epicFix', { n: Number(f.detail) }) }
  const label = t(`factory.ready.${f.id}`)
  if (f.id === 'open') return { label, text: f.ok ? f.detail : t('factory.ready.lineClosed', { state: f.detail }) }
  if (f.id === 'criteria')
    return {
      label,
      text: f.ok ? t('factory.ready.criteriaN', { n: Number(f.detail) }) : t('factory.ready.criteriaFix'),
    }
  if (f.id === 'kind')
    return {
      label,
      text: f.ok
        ? kindName(f.detail)
        : f.detail
          ? t('factory.ready.kindFix', { kind: f.detail })
          : t('factory.ready.kindNone'),
    }
  if (f.id === 'blockers')
    return {
      label,
      text: f.ok
        ? t('factory.ready.none')
        : t('factory.ready.waits', {
            keys: f.detail
              .split(', ')
              .map((x) => x.split(' ')[0])
              .join(', '),
          }),
    }
  return {
    label,
    text: f.ok
      ? ''
      : f.detail === 'report'
        ? t('factory.ready.lineReport')
        : t('factory.ready.lineOn', { state: t(`factory.state.${f.detail as FactoryState}`) }),
  }
}
// A fact's mark: held, failed, or (open blockers) waited for.
export const factMark = (f: FactoryFact) => (f.ok ? '✓' : f.id === 'blockers' ? '⧗' : '✕')
// The prompt the builder gets, in its order: the factory's blocks, the ticket's brief after instruction, kind and why.
export const briefParts = (
  r: FactoryReadyRow,
): { id: FactoryReadyRow['blocks'][number]['id'] | 'brief'; factory: boolean; label: string; text: string }[] => {
  const b = (id: FactoryReadyRow['blocks'][number]['id']) =>
    r.blocks
      .filter((x) => x.id === id)
      .map((x) => ({
        id,
        factory: true,
        label: `${t('factory.ready.fromFactory')} · ${t(`factory.ready.b.${id}`)}`,
        text: x.text,
      }))
  return [
    ...b('lessons'),
    ...b('instruction'),
    ...b('kind'),
    ...b('why'),
    ...(r.brief
      ? [{ id: 'brief' as const, factory: false, label: t('factory.ready.fromTracker'), text: r.brief }]
      : []),
    ...b('similar'),
  ]
}
// The ticket unread, the line not set up, or the ticket closed: nothing fixed in it lets it go; then those alone
// (hostd refuses them first too).
const stops = (r: FactoryReadyRow) =>
  r.facts.filter((f) => !f.ok && (f.id === 'tracker' || f.id === 'factory' || f.id === 'open'))
// What to fix before it can go: its red facts' texts (open blockers are waited for, not fixed).
export const fixesOf = (r: FactoryReadyRow) => {
  const s = stops(r)
  return (s.length ? s : r.facts.filter((f) => !f.ok && f.id !== 'blockers')).map((f) => factText(f).text).join('; ')
}
export const fixLine = (r: FactoryReadyRow) =>
  stops(r).length ? fixesOf(r) : t('factory.ready.fix', { what: fixesOf(r) })
export const judgment = (r: FactoryReady) =>
  t('factory.ready.gateDecides', { who: r.line.gate ?? t('factory.ready.you') })
// A judgment's label, and its model's advice (shadow: not admitted) or who decides it.
export const judgmentText = (r: FactoryReady, j: FactoryJudgment) => ({
  label: t(`factory.ready.j.${j.id}`),
  text:
    j.answer === null
      ? judgment(r)
      : t(j.shadow ? 'factory.ready.shadow' : 'factory.ready.advice', { answer: j.answer }),
})
// where: the project and host; protected: the line's globs, whose paths a change touches need the human's accept.
export function lineTags(r: FactoryReady, where: string): { text: string; warn?: true }[] {
  const l = r.line
  return [
    { text: where },
    {
      text: l.route
        ? t('factory.ready.router')
        : t('factory.ready.builder', { agent: [AGENT_NAME[l.agent], l.model].filter(Boolean).join(' ') }),
    },
    {
      text: l.reviewers.length
        ? t('factory.ready.reviewers', { agents: l.reviewers.map(configName).join(', ') })
        : t('factory.ready.noReviewer'),
    },
    { text: t('factory.ready.limits', { turns: l.maxTurns, usd: l.maxUsd }) },
    ...(l.protected.length
      ? [{ text: t('factory.ready.protected', { globs: l.protected.join(', ') }), warn: true as const }]
      : []),
    ...(l.halted ? [{ text: t('factory.ready.halted'), warn: true as const }] : []),
  ]
}
export const position = (r: FactoryReady) => t('factory.ready.position', { n: r.line.queued + 1, wip: r.line.wip })
// The card as markdown (the TUI's popup): the facts, an epic's rows each with theirs, the brief, the line.
export function readyDoc(r: FactoryReady, where: string): string {
  const facts = (x: FactoryReadyRow) =>
    x.facts.map((f) => {
      const w = factText(f)
      return `- ${factMark(f)} ${w.label}${w.text ? ` — ${w.text}` : ''}`
    })
  const brief = (x: FactoryReadyRow) =>
    briefParts(x).flatMap((b) => [`_${b.label}_`, '', '````text', b.text, '````', ''])
  const one = !r.epic ? r.rows[0] : undefined
  return [
    `## ${t('factory.ready.title')}`,
    '',
    ...(one
      ? facts(one)
      : [
          r.rows.length ? t('factory.ready.epic', { n: r.rows.length }) : t('factory.ready.noKids'),
          '',
          ...r.rows.flatMap((x) => [
            `### ${x.ready ? '✓' : '✕'} ${x.key} ${x.title}${x.kind ? ` · ${kindName(x.kind)}` : ''}`,
            '',
            ...facts(x),
            '',
            ...brief(x),
            '',
          ]),
        ]),
    ...r.judgments.map((j) => {
      const w = judgmentText(r, j)
      return `- ? ${w.label} — ${w.text}`
    }),
    '',
    ...(one && !one.ready ? [`**${fixLine(one)}**`, ''] : []),
    ...(one ? [`## ${t('factory.ready.brief')}`, '', ...brief(one), ''] : []),
    `## ${t('factory.ready.lineTitle')}`,
    '',
    lineTags(r, where)
      .map((x) => (!x.warn ? x.text : x.text.includes('*') ? `\`${x.text}\`` : `**${x.text}**`))
      .join(' · '),
    '',
    `_${t('factory.ready.settings')}_ · ${position(r)}`,
  ].join('\n')
}
