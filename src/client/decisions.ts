// The factory's decisions journal (factory.decisions): the CLI's lines, and the palettes' view of every connected host.
import type { FactoryDecision } from '../protocol.ts'
import type { Client } from './types.ts'

// A journal line: id, when, the item, the verdict and who, why, the watch, what came of it.
export const decisionLine = (d: FactoryDecision) =>
  [
    `#${d.id}`,
    new Date(d.ts).toISOString().slice(0, 16).replace('T', ' '),
    d.key,
    d.subject,
    `${d.verdict ?? '…'} by ${d.by}${d.revises ? `, revising #${d.revises}` : ''}`,
    d.outcome + (d.pending ? ' (yours)' : ''),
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
