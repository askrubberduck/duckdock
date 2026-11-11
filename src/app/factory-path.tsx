/** @jsxImportSource react */
// Factory › Line: a card's path (factory-motion/2-line.html .sts): a station a step it took (stepsOf, its origin
// dashed), linked, the newest at the right end, scrolled to it and faded at the left only when cut; the current one
// always drawn, where it stands now. Its rework's ↺ and the dashed arc back under the stations it went over.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import {
  critsOf,
  decidingOf,
  factsOf,
  heldWindow,
  HUMAN_FACTS,
  isCurrent,
  loopOf,
  MERGE_FACTS,
  needsHuman,
  nowOf,
  pathText,
  prOf,
  queueIn,
  RELEASE_FACTS,
  type Station,
  stagesOf,
  stepsOf,
  acceptorText,
} from '../client/lane.ts'
import { CRITERION_LOOK, fmtTime, REWORK_GLYPH, REWORK_ROLE } from '../client/look.ts'
import { ageOf, litOf, STAMP_MS } from '../client/motion.ts'
import { pulsing } from '../client/system.ts'
import { kindName, t } from '../i18n/index.ts'
import type { AgentKind, FactoryItem } from '../protocol.ts'
import { Facts } from './factory-board.tsx'
import type { FactoryProject } from './factory-parts.tsx'

const DAY = 86_400_000
// An agent: its diamond and its name in its colour.
const Agent = ({ a }: { a: AgentKind }) => <span className={`agent-glyph a-${a}`}>{`◆${a}`}</span>

// A station as the card draws it: its classes (ok, bad, blk, hu, paused, work, origin) and its words.
type Drawn = {
  cls: string
  body: ReactNode
  title?: string
  attrs?: Record<string, true | undefined>
}

export function Path({ p, i, now = Date.now() }: { p: FactoryProject; i: FactoryItem; now?: number }) {
  const k = `${p.host}/${p.id}/${i.key}`,
    w = nowOf(i, now),
    needs = needsHuman(i),
    stamp = ageOf('step', k) < STAMP_MS,
    beam = ageOf('beam', k) < STAMP_MS ? true : undefined,
    lit = beam ? litOf(k) : [],
    pass = !w?.mark && !p.halted && !p.paused ? true : undefined,
    pulse = i.state === 'claimed' && pulsing(p.host)
  // the gate deciding it now, by its matter's rung (decidingOf)
  const who = decidingOf(stagesOf(p.decisions, i)),
    WHO = { product: 'factory.stage.product', watch: 'factory.stage.watch', decide: 'factory.by.decide' } as const
  const deciding =
    who === 'you'
      ? t('factory.st.waitsYou', { what: t('factory.term.st.gate') })
      : who
        ? `${t('factory.term.st.gate')} · ${t('factory.st.deciding', { who: t(WHO[who]) })}`
        : t('factory.term.st.gate')
  const steps = stepsOf(i, p.log)
  // a fact of its ticket failed: not ready, before where it stands
  if (i.notReady) {
    let at = steps.findIndex(isCurrent)
    if (at < 0 && steps.at(-1)?.kind === 'queue') at = steps.length - 1 // a blocked one's queue
    steps.splice(at < 0 ? steps.length : at, 0, { kind: 'gate', mark: 'x', reason: i.reason })
  }
  // its origin once: a later run's entry is its requeue, its ↺ on the step after it
  for (let n = steps.length - 1; n > 0; n--) if (steps[n]!.kind === 'in') steps.splice(n, 1)
  const back = (s: Station) =>
    s.back && (
      <span
        className={`fac-back ${REWORK_ROLE[s.back.kind]}`}
        title={[t(`factory.path.back.${s.back.kind}`), s.back.why].filter(Boolean).join(' · ')}
      >
        {`${REWORK_GLYPH} `}
      </span>
    )
  const crits = () =>
    critsOf(i.prompt, i.verdict).map((c, n) => (
      <span
        key={n}
        className={`fac-crit ${c.mark}${lit.includes(n) ? ' lit' : ''}`}
        title={c.text}
      >
        {CRITERION_LOOK[c.mark].glyph}
      </span>
    ))
  const station = (s: Station, cur: boolean): Drawn[] => {
    switch (s.kind) {
      case 'in':
        return [
          {
            cls: 'origin',
            body: i.spawnedFrom
              ? `↳ ${i.spawnedFrom}`
              : i.source === 'human'
                ? t('factory.term.st.you')
                : t(`factory.ways.${i.source === 'agent' || i.source === 'chat' ? i.source : 'tracker'}`),
          },
        ]
      case 'gate': {
        if (s.mark === 'x' && !s.gate)
          // not ready (above)
          return [{ cls: 'bad', body: s.reason ?? '' }] // hostd's words: "not ready: <fact>: <what to fix>"
        if (cur) return [{ cls: who === 'you' ? 'hu' : '', body: deciding }]
        if (s.gate === 'clarify') return [{ cls: 'bad', body: t('factory.st.backlog', { why: s.reason ?? '' }) }]
        return [
          {
            cls: s.mark === 'x' ? 'bad' : '',
            title: s.reason ?? undefined,
            body: (
              <>
                {pathText({ ...s, cls: undefined }, () => t('factory.term.st.gate'))}
                {s.cls && <span className="chip">{[s.cls, i.classBy].filter(Boolean).join(' · ')}</span>}
              </>
            ),
          },
        ]
      }
      case 'queue':
        return [
          cur && i.blocked
            ? { cls: 'blk', body: t('factory.st.blocked') }
            : cur
              ? {
                  cls: '',
                  body: t('factory.st.queueAt', {
                    project: p.name,
                    n: queueIn(p.items, p.id).indexOf(i) + 1,
                  }),
                }
              : { cls: '', body: t('factory.term.st.queue') },
        ]
      case 'run':
        return [
          {
            cls: cur
              ? `work${w?.mark === 'ask' ? ' hu' : w?.mark === 'wait' ? ' paused' : ''}${s.agent ? ` a-${s.agent}` : ''}`
              : '',
            attrs: { 'data-now': cur || undefined, 'data-pass': (cur && pass) || undefined },
            body: (
              <>
                {s.agent ? <Agent a={s.agent} /> : t('factory.term.st.run', { n: s.run ?? 1 })}
                {cur && !w?.mark && ` · ${t('factory.st.turn', { n: i.turns })}`}
                {cur && p.halted && ` · ${t('factory.st.finishing')}`}
                {cur && w?.mark === 'wait' && ` · ${t('factory.st.waitsUntil', { at: fmtTime(i.waitUntil!) })}`}
                {cur && w?.mark === 'ask' && ` · ${t('factory.st.asksYou')}`}
              </>
            ),
          },
        ]
      case 'check':
        return [
          {
            cls: s.mark === 'x' ? 'bad' : '',
            body: cur
              ? `${t('factory.board.checking')}${p.halted ? ` · ${t('factory.st.finishing')}` : ''}`
              : t('factory.term.st.check'),
          },
        ]
      case 'reviewers':
        return cur
          ? [
              {
                cls: `work${s.agent ? ` a-${s.agent}` : ''}`,
                attrs: { 'data-crits': true, 'data-pass': pass, 'data-beam': beam },
                body: (
                  <>
                    {s.agent ? <Agent a={s.agent} /> : t('factory.term.st.review')} {crits()}
                    {w?.fallback && <span className="chip">{t('factory.fallback', { agent: w.fallback })}</span>}
                    {/* the line halted: its review finishes; all met, it is held there (no PR while stopped) */}
                    {p.halted
                      && ` · ${t(critsOf(i.prompt, i.verdict).every((c) => c.mark === 'pass') ? 'factory.st.heldHalt' : 'factory.st.finishing')}`}
                  </>
                ),
              },
            ]
          : [
              {
                cls: s.mark === 'x' ? 'bad' : '',
                body: (
                  <>
                    {s.agent ? <Agent a={s.agent} /> : t('factory.term.st.review')}{' '}
                    {s.mark === 'x' ? <span className="x">✗</span> : <span className="y">✓</span>}
                  </>
                ),
              },
            ]
      case 'review':
        if (s.review)
          return [
            {
              cls: s.mark === 'x' ? 'bad' : '',
              body: (
                <>
                  {t('factory.st.reviewRound', { n: s.review.round })} ·{' '}
                  {s.mark === 'x' ? <span className="x">{t('factory.st.changes')}</span> : <span className="y">✓</span>}
                </>
              ),
            },
          ]
        return [
          {
            cls: cur && needs ? 'hu' : '',
            body: t('factory.st.docTo', { kind: kindName(i.kind), acceptor: acceptorText(i.acceptor) }),
          },
        ]
      case 'pr': {
        const pr = prOf(s.reason ?? i.url)?.n
        const draft: Drawn = { cls: 'ok', body: `${t('factory.st.draftPr')}${pr ? ` #${pr}` : ''}` }
        if (!cur || !i.mergeWait) return [draft]
        const facts = factsOf(i.mergeWait, MERGE_FACTS),
          q = (p.mergeQueue ?? []).indexOf(i.key)
        return [
          draft,
          {
            cls: facts.some((f) => f.mark === 'c' && HUMAN_FACTS.includes(f.id)) ? 'hu' : '',
            title: i.mergeWait,
            attrs: { 'data-facts': true, 'data-beam': beam },
            body: (
              <>
                {t('factory.term.st.merge')}{' '}
                <Facts
                  facts={facts}
                  lit={lit}
                />
                {' · '}
                {q > 0 ? t('factory.st.queueN', { n: q + 1 }) : t('factory.st.next')}
              </>
            ),
          },
        ]
      }
      case 'merge': {
        const hw = heldWindow(i, p.config, now)
        const held: Drawn = {
          cls: cur ? '' : 'ok',
          body: cur && hw ? t('factory.st.held', { left: Math.ceil(hw.left / DAY) }) : t('factory.state.merged'),
        }
        if (!cur || !i.releaseWait) return [held]
        const facts = factsOf(i.releaseWait, RELEASE_FACTS)
        return [
          held,
          {
            cls: facts.some((f) => f.mark === 'c' && HUMAN_FACTS.includes(f.id)) ? 'hu' : '',
            title: i.releaseWait,
            attrs: { 'data-facts': true, 'data-beam': beam },
            body: (
              <>
                {t('factory.term.st.release')}{' '}
                <Facts
                  facts={facts}
                  lit={lit}
                />
              </>
            ),
          },
        ]
      }
      case 'release':
        return [
          i.state === 'escaped'
            ? { cls: 'bad', body: `✕ ${t('factory.term.st.escaped')}` }
            : i.state === 'kept'
              ? { cls: 'ok', body: `✓ ${t('factory.term.st.kept')}` }
              : i.state === 'accepted' || i.state === 'applied'
                ? { cls: 'ok', body: `✓ ${acceptorText(i.acceptedBy ?? i.acceptor)}` }
                : { cls: '', body: t('factory.term.st.release') },
        ]
      case 'human':
        return [
          {
            cls: cur && needs ? 'hu' : '',
            body: t('factory.st.waitsYou', {
              what: t(
                i.dispute ? 'factory.st.dispute' : i.ask || i.asking ? 'factory.st.question' : 'factory.term.st.you',
              ),
            }),
          },
        ]
      case 'ws':
        return [{ cls: '', body: pathText(s, () => t('factory.term.st.ws')) }]
    }
  }
  const drawn = steps.flatMap((s, n) => {
    const cur = isCurrent(s) || (s.kind === 'queue' && n === steps.length - 1),
      xs = station(s, cur)
    // a station drawn as two (a PR and its merge, held and its release): the last one current
    return xs.map((x, m) => ({ ...x, s, cur: cur && m === xs.length - 1, first: m === 0 }))
  })
  const loops = steps.flatMap((s, n) => {
    const at = loopOf(steps, n)
    return at == null ? [] : [{ at, to: n - 1, role: REWORK_ROLE[s.back!.kind] }]
  })
  const box = useRef<HTMLDivElement>(null)
  const [lay, setLay] = useState<{ cut: boolean; arcs: { left: number; width: number; role: string; to: number }[] }>({
    cut: false,
    arcs: [],
  })
  // scrolled to its end when a station comes (not on every render: a reader's scroll stays); cut: something left of
  // the view; an arc under the stations from where it went back
  const seen = useRef(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (seen.current !== drawn.length) ((el.scrollLeft = el.scrollWidth), (seen.current = drawn.length))
    const els = [...el.querySelectorAll<HTMLElement>(':scope > .fac-st[data-step]')]
    const mid = (n: number) => {
      const x = els.find((e) => e.dataset.step === String(n))
      return x ? x.offsetLeft + x.offsetWidth / 2 : 0
    }
    const next = {
      cut: el.scrollLeft > 0,
      arcs: loops.map((l) => ({ left: mid(l.at), width: mid(l.to) - mid(l.at), role: l.role, to: l.to })),
    }
    setLay((a) => (JSON.stringify(a) === JSON.stringify(next) ? a : next))
  })
  return (
    <div
      className={`fac-sts${lay.cut ? ' cut' : ''}`}
      ref={box}
    >
      {drawn
        .map((x, n) => (
          <span
            key={n}
            className={[
              'fac-st',
              x.cls,
              x.cur && 'cur',
              n === drawn.length - 1 && stamp && 'enter',
              n === drawn.length - 1 && pulse && 'pulse',
            ]
              .filter(Boolean)
              .join(' ')}
            title={x.title ?? x.s.reason ?? undefined}
            data-step={x.first ? steps.indexOf(x.s) : undefined}
            {...x.attrs}
          >
            {x.first && back(x.s)}
            {x.body}
          </span>
        ))
        .flatMap((el, n) =>
          n
            ? [
                <i
                  key={`l${n}`}
                  className="link"
                />,
                el,
              ]
            : [el],
        )}
      {lay.arcs.map((a, n) => (
        <i
          key={`a${n}`}
          className={`fac-loop ${a.role}${stamp && a.to === steps.length - 2 ? ' enter' : ''}`}
          style={{ left: a.left, width: a.width }}
        />
      ))}
    </div>
  )
}
