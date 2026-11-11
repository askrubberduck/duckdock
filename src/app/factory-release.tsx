/** @jsxImportSource react */
// Factory › Line: a project's release candidate as a card in the held section (factory-motion/2-line.html .relrow):
// its tag, its sha and the runs it joins, R1–R5 as stations, what it waits for, a stamp at the right; its joined runs'
// cards under it, a line from each one's last station converging into the stamp. A click or Enter opens its inspector.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { candidateFacts, candidateOf, factGlyph, HUMAN_FACTS, releaseLine, short } from '../client/lane.ts'
import { ageOf, MOTION_MS, STAMP_MS } from '../client/motion.ts'
import { t, tn } from '../i18n/index.ts'
import type { FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'
import { reduced } from './prefs.ts'

// The lines from each joined card's last station into the stamp: right to the group's edge, then into the card's
// middle; measured after layout, in the group (the svg's parent), again as it resizes. fresh: a run's that just joined
// draws in, its dash its path's length (none with reduced motion).
function Converge({ fresh }: { fresh: (n: number) => boolean }) {
  const ref = useRef<SVGSVGElement>(null)
  const [paths, setPaths] = useState<string[]>([]),
    [, resized] = useState(0)
  useEffect(() => {
    const g = ref.current?.parentElement
    if (!g || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(() => resized((n) => n + 1))
    o.observe(g)
    return () => o.disconnect()
  }, [])
  useLayoutEffect(() => {
    for (const el of ref.current?.querySelectorAll<SVGPathElement>('path.enter') ?? [])
      el.style.setProperty('--len', String(el.getTotalLength()))
  })
  useLayoutEffect(() => {
    const g = ref.current?.parentElement
    if (!g) return
    const gr = g.getBoundingClientRect(),
      row = g.querySelector<HTMLElement>(':scope > .fac-relrow')?.getBoundingClientRect(),
      stamp = g.querySelector<HTMLElement>(':scope > .fac-relrow .stamp')?.getBoundingClientRect()
    if (!row || !stamp) return
    const xC = gr.width - 14,
      yR = row.top - gr.top + row.height / 2
    const next = [...g.querySelectorAll<HTMLElement>(':scope > .fac-row')].flatMap((k) => {
      const last = [...k.querySelectorAll<HTMLElement>('.fac-st')].at(-1)?.getBoundingClientRect()
      if (!last) return []
      const x0 = Math.min(last.right, k.getBoundingClientRect().right) - gr.left,
        y0 = last.top - gr.top + last.height / 2,
        sg = yR < y0 ? -1 : 1
      return [
        `M${x0},${y0} H${xC - 8} Q${xC},${y0} ${xC},${y0 + 8 * sg} V${yR - 8 * sg} Q${xC},${yR} ${xC - 8},${yR} H${stamp.right - gr.left + 4}`,
      ]
    })
    setPaths((x) => (x.join() === next.join() ? x : next))
  })
  return (
    <svg
      ref={ref}
      aria-hidden
    >
      {paths.map((d, n) => (
        <path
          key={n}
          d={d}
          className={fresh(n) && !reduced() ? 'enter' : undefined}
        />
      ))}
    </svg>
  )
}

// One render again once ms are up (a motion that ends with no read to redraw it); dropped on unmount.
function Expire({ ms, then }: { ms: number; then: () => void }) {
  useEffect(() => {
    const t = setTimeout(then, Math.max(0, ms))
    return () => clearTimeout(t)
  }, [])
  return null
}
// A project's tag cut within MOTION_MS (motion.ts tag): its release card stays that long, stamped.
export const tagJust = (p: FactoryProject) =>
  p.releases?.tags.find((x) => ageOf('tag', `${p.host}/${p.id}/${x.tag}`) < MOTION_MS)
// A render function, not a component: the Line's tests find its elements. rows: its joined runs' cards.
export function releaseGroup(
  p: FactoryProject,
  rows: ReactNode,
  client: Client,
  act: (p: Promise<unknown>) => Promise<void>,
  open: () => void,
  on: boolean, // its inspector open
  redraw: () => void, // the screen rendered again: the stamp's card goes as its time is up
) {
  const runs = candidateOf(p.items),
    rl = p.releases,
    facts = candidateFacts(runs, p.signoff),
    cur = facts.find((f) => f.mark === 'c'),
    hu = !!cur && HUMAN_FACTS.includes(cur.id),
    sha = rl?.sha ?? p.signoff,
    line = releaseLine(runs[0]?.releaseWait)
  const fresh = (n: number) => !!runs[n] && ageOf('join', `${p.host}/${p.id}/${runs[n].key}`) < STAMP_MS * 2
  // a tag just cut (motion.ts tag): the card stays a while, its stamp the tag, stamped on
  const cut = !runs.length && !p.signoff ? tagJust(p) : undefined,
    stampAge = cut ? ageOf('tag', `${p.host}/${p.id}/${cut.tag}`) : Infinity
  return (
    <div
      key={`${p.host}/${p.id}`}
      className="fac-q fac-relg"
      data-joined={p.id}
    >
      <Converge fresh={fresh} />
      {cut && (
        <Expire
          key={cut.tag}
          ms={MOTION_MS - stampAge}
          then={redraw}
        />
      )}
      <div
        className={`fac-relrow${hu ? ' hu' : ''}`}
        data-release
        // the belt while it is a candidate (its recipe's facts being checked), with the line's (use-belt.ts)
        data-belt={runs.length > 0 || undefined}
        role="group"
        // its inspector's anchor: a press on the card while it is open closes it, it does not open it again
        aria-haspopup="dialog"
        aria-expanded={on}
        onClick={(e) => !(e.target as Element).closest?.('button') && open()}
      >
        <div className="meta">
          <div className="t1">
            <button
              className="key ttl"
              aria-haspopup="dialog"
              aria-expanded={on}
              onClick={open}
            >
              {cut?.tag ?? rl?.next ?? t('factory.rel.candidate')}
            </button>
            <span className="kind">{t('factory.rel.kind')}</span>
          </div>
          <div className="t2">
            {cut
              ? tn('factory.rel.joined', cut.n, { sha: short(cut.sha) })
              : tn('factory.rel.joined', runs.length, { sha: sha ? short(sha) : '—' })}
          </div>
        </div>
        <div className="trk">
          <div className="fac-sts">
            {facts.flatMap((f, n) => [
              ...(n
                ? [
                    <i
                      key={`l${f.id}`}
                      className="link"
                    />,
                  ]
                : []),
              <span
                key={f.id}
                className={`fac-st${f.mark === 'd' ? ' ok' : ''}${f.mark === 'c' ? ` cur${HUMAN_FACTS.includes(f.id) ? ' hu' : ''}` : ''}`}
                data-fact={f.id}
              >
                {f.id} {f.mark === 'c' && !HUMAN_FACTS.includes(f.id) ? '▍' : factGlyph(f)}
              </span>,
            ])}
          </div>
          <div
            className={`doing${hu ? ' need' : ''}`}
            title={runs[0]?.releaseWait ?? undefined}
          >
            {line === 'hold' ? t('factory.rel.hold') : (line ?? '')}
            {p.signoff && (
              <button
                className="sm primary"
                title={p.signoff}
                onClick={() => act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! }))}
              >
                {t('factory.signoff', { sha: short(p.signoff) })}
              </button>
            )}
          </div>
        </div>
        {cut ? (
          <span className={`stamp tagged${stampAge < STAMP_MS ? ' enter' : ''}`}>
            ● {t('factory.rel.tag', { tag: cut.tag })}
          </span>
        ) : (
          <span className="stamp">◉ {rl?.next ?? t('factory.rel.candidate')}</span>
        )}
      </div>
      {rows}
    </div>
  )
}
