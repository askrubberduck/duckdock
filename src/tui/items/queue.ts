import { canSteerQueued } from '../../agents.ts'
import { t, tn } from '../../i18n/index.ts'
import type { QueueAction } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cur, Item } from './pop.ts'

const firstLine = (s: string) =>
  s
    .split('\n')
    .find((l) => l.trim())
    ?.trim() ?? ''

export function queueItems(
  { cur }: { cur: Cur | undefined },
  { act }: { act: (id: string, action: QueueAction) => void },
): Item[] {
  const xs = cur?.session.queue ?? []
  if (!cur || !xs.length) return [{ left: t('queue.empty'), right: '', fg: C.dim }]
  const canSteer = canSteerQueued(cur.session)
  return xs.map((q, i) => {
    const off = !cur.host.connected || !!q.sending
    const atts = q.attachments?.length ? `[${tn('queue.attCount', q.attachments.length)}]` : ''
    const label = firstLine(q.text) || atts
    const right = [atts && firstLine(q.text) ? atts : '', q.sending ? t('queue.sending') : '']
      .filter(Boolean)
      .join(' · ')
    return {
      id: q.id,
      left: `${i + 1}  ${label}`,
      right,
      keep: true,
      ...(q.sending && { fg: C.dim }),
      ...(!off && {
        // one that stops the turn takes its own key, never Enter
        ...(canSteer && { run: () => act(q.id, 'steer') }),
        keys: {
          s: () => act(q.id, 'steer'),
          e: () => act(q.id, 'edit'),
          d: () => act(q.id, 'delete'),
          ...(xs.length > 1 && i > 0 && !xs[i - 1]?.sending && { K: () => act(q.id, 'up') }),
          ...(xs.length > 1 && i < xs.length - 1 && !xs[i + 1]?.sending && { J: () => act(q.id, 'down') }),
          ...(cur.session.queuePaused && { r: () => act('', 'resume') }),
          ...((xs.length > 1 || cur.session.queuePaused) && { C: () => act('', 'clear') }),
        },
      }),
    }
  })
}
