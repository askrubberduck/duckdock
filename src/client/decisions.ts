// The factory's decisions journal (factory.decisions): the CLI's lines, and the palettes' view of every connected host.
import { t } from '../i18n/index.ts'
import type { DecideQuestion, FactoryDecision, FactoryMisses } from '../protocol.ts'
import type { Client } from './types.ts'

// A journal line: id, when, the item, the verdict and who, why, the watch, what came of it.
export const decisionLine = (d: FactoryDecision) =>
  [
    `#${d.id}`,
    new Date(d.ts).toISOString().slice(0, 16).replace('T', ' '),
    d.key,
    d.subject,
    `${d.verdict ?? '…'} by ${d.by}${d.revises ? `, revising #${d.revises}` : ''}`,
    d.outcome,
    [
      d.reason,
      d.watch && `watch ${d.watch.answer} ${Math.round(d.watch.p * 100)}% on ${d.watch.point}: ${d.watch.reason}`,
    ]
      .filter(Boolean)
      .join(' · '),
  ].join('\t')

// A palette row of the journal, for both frontends: the line (tabs as two spaces), its project and host.
export const decisionRow = ({ host, d }: { host: string; d: FactoryDecision }, project: string) => ({
  line: decisionLine(d).replaceAll('\t', '  '),
  where: `${project} · ${host}`,
})

// The hosts' latest decisions, newest first; a host that fails gives none.
export async function journal(call: Client['call'], hosts: string[], limit = 200) {
  const per = await Promise.all(
    hosts.map((host) =>
      call(host, 'factory.decisions', { limit }).then(
        (ds) => ds.map((d) => ({ host, d })),
        () => [],
      ),
    ),
  )
  return per.flat().sort((a, b) => b.d.ts - a.d.ts)
}

// How the decide model's answers missed the human's, a part each: the wrong passes of the stops (with none to test it on
// too; a keep lets nothing through and has no such part), the wrong refusals, the undecided. An eval before they were
// counted: none.
export const missesOf = (q: DecideQuestion, e: Partial<FactoryMisses>) =>
  e.allow === undefined
    ? []
    : [
        ...(q === 'keep' ? [] : [t('factory.met.allow', { k: e.allow, n: e.stops ?? 0 })]),
        ...(e.refuse ? [t('factory.met.refuse', { n: e.refuse })] : []),
        ...(e.undecided ? [t('factory.met.undecided', { n: e.undecided })] : []),
      ]
