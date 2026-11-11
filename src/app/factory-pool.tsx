/** @jsxImportSource react */
// Factory › Line: the backlog pool at the top of the list (factory-motion/2-line.html .pool): the trackers' open
// tickets not on the line (backlogOf), the newest six as chips, a ticket sent back solid, one not ready its reason
// in red; then how tickets came on (the line's items by source and the gate's clarifies). A chip drags into a queue
// of a project its tracker maps (the project's origin): dropped on a queued card, there (factory.enqueue before).
import { backlogOf, verdictOf } from '../client/lane.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { LineActions, LineModel } from './factory-line.tsx'
import type { FactoryProject } from './factory-parts.tsx'

const CHIPS = 6
// A project's tracker, as the screens map it (its origin's tickets in state.tickets).
export const originOf = (p: Pick<FactoryProject, 'host' | 'id'>) =>
  state.hosts.find((h) => h.name === p.host)?.projects.find((x) => x.id === p.id)?.origin
// A chip's drag: its tracker and key (the drop targets: queued cards of that tracker's projects).
export const chipDrag = (origin: string, key: string) => `bk:${origin}\n${key}`
export const chipOf = (drag: string) => {
  if (!drag.startsWith('bk:')) return null
  const [origin = '', key = ''] = drag.slice(3).split('\n')
  return { origin, key }
}

export function backlogPool(
  { projects, drag }: Pick<LineModel, 'projects' | 'drag'>,
  a: Pick<LineActions, 'openTicket' | 'setDrag'>,
) {
  const origins = [...new Set(projects.map(originOf).filter((o): o is string => !!o))]
  const chips = origins
    .flatMap((origin) => {
      const ps = projects.filter((p) => originOf(p) === origin),
        items = ps.flatMap((p) => p.items)
      return backlogOf(state.tickets.get(origin)?.tickets ?? [], items, Infinity).rows.map((x) => {
        const was = items.find((i) => i.key === x.key && i.state === 'dropped')
        return { origin, project: ps[0]!.id, x, back: !!was, why: was?.notReady ? was.reason : null }
      })
    })
    .sort((u, v) => v.x.updatedAt.localeCompare(u.x.updatedAt))
  const items = projects.flatMap((p) => p.items),
    n = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).length
  const flows = [
    t('factory.pool.queued', { n: n((i) => i.source === 'human') }),
    t('factory.pool.intake', { n: n((i) => i.source.startsWith('tracker:')) }),
    t('factory.pool.chat', { n: n((i) => i.source === 'chat') }),
    t('factory.pool.notReady', { n: n((i) => !!i.notReady) }),
    t('factory.pool.clarify', {
      n: projects.flatMap((p) => p.log).filter((l) => verdictOf(l) === 'clarify').length,
    }),
  ]
  if (!origins.length) return null
  return (
    <div
      className="fac-box fac-pool"
      data-pool
    >
      <div className="hd">
        <span className="lbl">{t('factory.pool.title')}</span>
        <span className="c">{t('factory.pool.open', { n: chips.length })}</span>
      </div>
      <div className="chips">
        {chips.slice(0, CHIPS).map(({ origin, project, x, back, why }) => (
          <button
            key={`${origin}/${x.key}`}
            className={`bk${back ? ' back' : ''}${drag === chipDrag(origin, x.key) ? ' dragging' : ''}`}
            data-key={x.key}
            data-backlog={project} // its project (one of its tracker's): where a row grows from it (use-flip.ts)
            title={[x.title, t('factory.pool.dragHint')].join('\n')}
            draggable
            disabled={!a.openTicket}
            onClick={() => a.openTicket?.(x.key)}
            // setDrag after dragstart, as the rows': rendering the drop targets in it would end the drag at once
            onDragStart={(e) => (
              (e.dataTransfer.effectAllowed = 'copy'),
              e.dataTransfer.setData('text/x-dd-enqueue', x.key),
              setTimeout(() => a.setDrag(chipDrag(origin, x.key)))
            )}
            onDragEnd={() => a.setDrag('')}
          >
            <b>{x.key}</b>
            {why ? <span className="nr">✕ {why}</span> : back ? '↩ ' : null}
            {x.title}
          </button>
        ))}
        {chips.length > CHIPS && <span className="bk more">{t('factory.pool.more', { n: chips.length - CHIPS })}</span>}
      </div>
      <div className="outs">
        <span>{flows.slice(0, 2).join(' · ')}</span>
        <span>{flows.slice(2, 4).join(' · ')}</span>
        <span>{flows[4]}</span>
      </div>
    </div>
  )
}
