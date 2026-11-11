/** @jsxImportSource react */
// Factory › Line: a row's inspector (client/inspect.ts) in a popover from its key: why, kind, class, who works it,
// its facts, blockers, criteria, reviews, merge and release, its path with its matter's rungs. Its facts and review
// rounds are read while it is open.
import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { inspectData, inspectDone, inspectOf } from '../client/inspect.ts'
import { titleOf } from '../client/lane.ts'
import { usePolled } from '../client/ticket-lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryItem } from '../protocol.ts'
import { Stages, type FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'
import { Popover, type Anchor } from './ui/menu.tsx'

export function Inspect({
  client,
  p,
  i,
  at,
  close,
}: {
  client: Client
  p: FactoryProject
  i: FactoryItem
  at: Anchor
  close: () => void
}) {
  useEffect(() => () => inspectDone(p.host, i), [`${p.host}/${p.id}/${i.key}/${i.run}`]) // closed: read afresh next time
  const [got] = usePolled(() => inspectData(client.call, p.host, i), `${p.host}/${p.id}/${i.key}/${i.run}`)
  const secs = inspectOf(i, {
    items: p.items,
    log: p.log,
    decisions: p.decisions,
    config: p.config,
    ...got,
    now: Date.now(),
  })
  // in body, as Menu's: an ancestor's mask or transform clips even a fixed popover; no document: a server render (tests)
  const portal = (x: ReactNode) => (globalThis.document ? createPortal(x, document.body) : x)
  return portal(
    <Popover
      anchor={at}
      close={close}
      role="dialog"
      aria-label={`${t('factory.insp.title')} · ${i.key}`}
      className="fac-insp"
      data-insp={i.key}
    >
      <div className="mono dim small">{i.key}</div>
      <h3>{titleOf(i)}</h3>
      {secs.map((s) => (
        <div
          key={s.id}
          className="fac-insp-sec"
          data-sec={s.id}
        >
          <div className="fac-insp-l dim">{t(`factory.insp.${s.id}`)}</div>
          <div className="fac-insp-v">
            {s.note && <div>{s.note}</div>}
            {s.inline ? (
              <div className="fac-insp-fs">
                {s.rows.map((r) => (
                  <span
                    key={r.label}
                    className={r.tone}
                  >
                    {r.mark} {r.label}
                  </span>
                ))}
              </div>
            ) : (
              s.rows.map((r, n) => (
                <div
                  key={n}
                  className={`fac-insp-r ${r.tone ?? ''}`}
                >
                  {r.mark && <b>{r.mark}</b>}
                  {r.label && <span className="dim">{r.label}</span>}
                  <span>
                    {r.text}
                    {r.agent && <span className={`agent-glyph a-${r.agent}`}>{` ${r.agent}`}</span>}
                  </span>
                </div>
              ))
            )}
            {s.stages && (
              <Stages
                s={s.stages.s}
                config={s.stages.config}
              />
            )}
          </div>
        </div>
      ))}
    </Popover>,
  )
}
