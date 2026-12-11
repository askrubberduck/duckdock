/** @jsxImportSource react */
// Factory's two views of the same tickets (design-factory-floor §2): the Floor, stations left to right, a chip per
// ticket under its station with its COND and DETAIL (fmt.ts), the queue a stack, the release a box; the Board, the
// phases as columns, a row per project in All. A chip or a card opens the ticket card; a queued card drags to a new
// place in its project's queue (factory.rank), a backlog ticket into a queue (factory.enqueue).
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'

import { COLUMNS, columnOf, STATIONS, type Column, type Fmt } from '../client/fmt.ts'
import { candidateOf, queueIn, titleOf } from '../client/lane.ts'
import { ageOf, MOTION_MS } from '../client/motion.ts'
import { t } from '../i18n/index.ts'
import { rankable, type FactoryItem } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import type { FactoryProject } from './factory-parts.tsx'
import { chipDrag, chipOf } from './factory-pool.ts'
import { reduced } from './prefs.ts'

// Render functions, not components: the screen's tests read their elements (factory-harness.tsx); their state is the
// screen's (FloorUi, BoardUi).
// A ticket on the screen: its project, item, key (host/project/key, motion.ts's), its words and its project's colour.
export type Tok = { p: FactoryProject; i: FactoryItem; k: string; f: Fmt; pc: string }
// A backlog ticket (the tracker's, not on the line): its tracker, the projects it may go to.
export type Back = { origin: string; x: Ticket; pc: string; ids: string }
export type Open = (k: string) => void
export type Menu = (k: string, at: { x: number; y: number }) => void

// PHASE, COND (its object) and DETAIL as board codes; phase: shown (the board's cards, the card's head).
export const ann = (f: Fmt, phase?: boolean) => (
  <span className="ff-fl">
    {phase && <span className={`an ph ${f.phase}`}>{f.phase}</span>}
    {f.cond && <span className={`an ${f.cond}`}>{[f.cond, f.obj].filter(Boolean).join(' ')}</span>}
    <span className="dt">{f.detail}</span>
  </span>
)
const pcOf = (pc: string) => ({ '--pc': pc }) as CSSProperties
const tone = (f: Fmt) => (f.cond === 'YOU' ? ' need' : f.cond === 'FAIL' ? ' bad' : '')

// A chip (the design's token): its key and COND, its title, its DETAIL and project. A YOU just raised lifts (motion.ts
// flash). bare: the key alone (the failed tray).
export function chip(x: Tok, open: Open, menu: Menu, bare?: boolean) {
  return (
    <button
      key={x.k}
      className={`tok${tone(x.f)}${x.f.cond === 'YOU' && ageOf('flash', x.k) < MOTION_MS ? ' lift' : ''}`}
      style={pcOf(x.pc)}
      data-tok={x.k}
      data-key={x.i.key}
      data-state={x.i.state}
      title={`${x.i.key} · ${x.p.name}: ${titleOf(x.i)}`}
      onClick={() => open(x.k)}
      onContextMenu={(e) => (e.preventDefault(), menu(x.k, { x: e.clientX, y: e.clientY }))}
    >
      <span className="tok-top">
        <span className={`meta${x.f.cond === 'YOU' ? ' accent' : ''}`}>{x.i.key}</span>
        {!bare && x.f.cond && <span className="meta">{[x.f.cond, x.f.obj].filter(Boolean).join(' ')}</span>}
      </span>
      {!bare && (
        <>
          <span className="xs trunc">{titleOf(x.i)}</span>
          <span className="meta trunc">{[x.f.detail, x.p.name].filter(Boolean).join(' · ')}</span>
        </>
      )}
    </button>
  )
}

// Moves a chip or card as its state changes (motion.ts step): from where it stood to where it stands now; one going
// back (rework) arcs. Reduced motion: none.
export function useMoves(box: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, DOMRect>())
  useLayoutEffect(() => {
    const next = new Map<string, DOMRect>()
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-tok]') ?? []) {
      const k = el.dataset.tok!,
        r = el.getBoundingClientRect(),
        was = last.current.get(k)
      next.set(k, r)
      if (!was || reduced() || ageOf('step', k) > MOTION_MS || !el.animate) continue
      const dx = was.left - r.left,
        dy = was.top - r.top
      if (Math.abs(dx) + Math.abs(dy) < 2) continue
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          ...(dx > 0 ? [{ transform: `translate(${dx / 2}px, ${dy / 2 - 36}px)`, offset: 0.5 }] : []),
          { transform: 'none' },
        ],
        { duration: 720, easing: 'cubic-bezier(.2,0,0,1)' },
      )
    }
    last.current = next
  })
}

// A station's dot while it holds tickets: the queue hollow, the gate the human's, the release a PR's.
const STN_DOT: Record<string, string> = { QUEUE: 'hollow', GATE: 'accent', HELD: 'warn', RELEASE: 'gh-success' }

// The Floor: the stations in a row (two on a tablet, down on a phone), each its chips; the queue a stack of three and
// "+N"; the release a box a project (its candidate's keys, else its last tag); under it the week's KEPT and FAILED, the
// failed in their red tray, and the one toast.
type FloorUi = { all: boolean } // the queue's stack opened
export function floor({
  ui,
  setUi,
  toks,
  projects,
  open,
  menu,
  openRelease,
  stopped,
  kept,
  failed,
  board,
  toast,
}: {
  ui: FloorUi
  setUi: (ui: FloorUi) => void
  toks: Tok[]
  projects: { p: FactoryProject; pc: string }[]
  open: Open
  menu: Menu
  openRelease: (p: FactoryProject) => void
  stopped: boolean
  kept: number // the week's tickets kept (KEPT)
  failed: Tok[] // and failed (FAILED), in their tray
  board: () => void
  toast: string
}) {
  const { all } = ui
  const at = (s: string) => toks.filter((x) => x.f.phase === s) // the queue in its order: the screen's
  return (
    <>
      <div
        className="stations fac-body"
        data-floor
      >
        {STATIONS.map((s) => {
          const xs = at(s),
            stack = s === 'QUEUE' && !all && xs.length > 1, // its head; the next ones under its "+N"
            q = stack ? xs.slice(0, 1) : s === 'RELEASE' ? [] : xs, // the release's: keys in its box
            boxes =
              s === 'RELEASE' ? projects.filter(({ p }) => candidateOf(p.items).length || p.releases?.tags.length) : [],
            on = xs.length > 0 || boxes.length > 0,
            busy = ['BUILD', 'CHECK', 'INSPECT'].includes(s) && xs.some((x) => !x.f.cond)
          return (
            <section
              key={s}
              className={`stn${on ? ' active' : ''}${s === 'GATE' && on ? ' gate' : ''}${stopped && s !== 'GATE' ? ' halt' : ''}`}
              aria-label={s}
              data-station={s}
            >
              <div className="stn-h">
                <span className="nm">
                  <span className={`dot${on ? ` ${STN_DOT[s] ?? 'ok'}` : ''}`} />
                  {s}
                  {busy && !stopped && <i className={`lp lp-${s}`} />}
                </span>
                <span className="meta">{xs.length}</span>
              </div>
              {!on && <span className="xs faint">{t('factory.floor.idle')}</span>}
              {q.map((x) => chip(x, open, menu))}
              {s === 'QUEUE' && xs.length > 1 && (
                <button
                  className="link ff-more"
                  aria-expanded={all}
                  onClick={() => setUi({ all: !all })}
                >
                  {all ? '−' : t('factory.floor.more', { n: xs.length - 1 })}
                </button>
              )}
              {boxes.map(({ p, pc }) =>
                releaseBox(
                  p,
                  pc,
                  toks.find((x) => x.p === p && x.f.phase === 'RELEASE')?.f,
                  () => openRelease(p),
                  open,
                  menu,
                ),
              )}
            </section>
          )
        })}
      </div>
      <div className="ff-week">
        <span className={`an ac${kept ? ' lit' : ''}`}>KEPT {kept}</span>
        <button
          className={`an ac fail${failed.length ? ' lit' : ''}`}
          onClick={board}
        >
          FAILED {failed.length} ›
        </button>
        {failed.length > 0 && (
          <span
            className="ff-tray"
            data-tray
          >
            {failed.map((x) => chip(x, open, menu, true))}
          </span>
        )}
        {toastOf(toast)}
      </div>
    </>
  )
}
const toastOf = (text: string) => (
  <span
    className={`ff-toast trunc${text ? ' on' : ''}`}
    role="status"
  >
    {text}
  </span>
)

// A project's release box: its candidate (the next tag, its runs' keys dropping in as they join) and what it waits
// for, else its last tag. A click its R1–R5 (ReleaseInspect).
function releaseBox(p: FactoryProject, pc: string, f: Fmt | undefined, open: () => void, openKey: Open, menu: Menu) {
  const runs = candidateOf(p.items),
    last = p.releases?.tags[0],
    tag = runs.length ? (p.releases?.next ?? t('factory.rel.candidate')) : last?.tag
  return (
    <div
      key={`${p.host}/${p.id}`}
      className={`ff-box${runs.length ? '' : ' tagged'}`}
      style={pcOf(pc)}
      data-release={p.id}
    >
      <button
        className={`ff-tag${last && ageOf('tag', `${p.host}/${p.id}/${last.tag}`) < MOTION_MS ? ' fresh' : ''}`}
        aria-haspopup="dialog"
        onClick={open}
      >
        {tag}
      </button>
      {runs.length > 0 ? (
        <span className="keys">
          {runs.map((i) => (
            <button
              key={i.key}
              className={ageOf('join', `${p.host}/${p.id}/${i.key}`) < MOTION_MS ? 'in' : undefined}
              data-tok={`${p.host}/${p.id}/${i.key}`}
              data-key={i.key}
              data-state={i.state}
              onClick={() => openKey(`${p.host}/${p.id}/${i.key}`)}
              onContextMenu={(e) => (
                e.preventDefault(),
                menu(`${p.host}/${p.id}/${i.key}`, { x: e.clientX, y: e.clientY })
              )}
            >
              {i.key}
            </button>
          ))}
        </span>
      ) : (
        last && <span className="dt">KEPT {last.n}</span>
      )}
      {f && ann(f)}
    </div>
  )
}

const CELL_N = 4
// The Board: the phases' columns; in All a row a project (collapsed by a click on its head), else one; a cell its first
// four cards and "+N". On a phone one column at a time, by its tabs. The queue's cards drag to a new place (rank), a
// backlog ticket into a project's queue (enqueue).
export type BoardUi = {
  shut: string[] // the project rows folded
  wide: string[] // the cells opened past their four
  col: Column // a phone's column
  drag: string // a queued card's k, or a backlog ticket's chipDrag
}
export const BOARD_UI: BoardUi = { shut: [], wide: [], col: 'QUEUE', drag: '' }
export function board({
  ui,
  setUi,
  toks,
  backlog,
  rows,
  open,
  menu,
  rank,
  enqueue,
  backMenu,
  toast,
}: {
  ui: BoardUi
  setUi: (f: (ui: BoardUi) => BoardUi) => void
  toks: Tok[]
  backlog: Back[]
  rows: { p: FactoryProject; pc: string; you: boolean }[]
  open: Open
  menu: Menu
  rank: (p: FactoryProject, key: string, before: string | null) => void
  enqueue: (p: FactoryProject, key: string, before: string | null) => void
  backMenu: (b: Back, at: { x: number; y: number }) => void // a backlog ticket's: into a queue, without a drag
  toast: string
}) {
  const cols = Object.keys(COLUMNS) as Column[]
  const { col, drag } = ui,
    shut = new Set(ui.shut),
    wide = new Set(ui.wide),
    setDrag = (drag: string) => setUi((u) => ({ ...u, drag })),
    widen = (ck: string) => setUi((u) => ({ ...u, wide: [...u.wide, ck] }))
  const n = (c: Column) => toks.filter((x) => columnOf(x.f.phase) === c).length + (c === 'BACKLOG' ? backlog.length : 0)
  const one = rows.length === 1
  return (
    <div
      className="ff-board fac-body"
      data-board
    >
      <div
        className="ptabs"
        role="tablist"
      >
        {cols.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={c === col}
            onClick={() => setUi((u) => ({ ...u, col: c }))}
          >
            {c}
            <span>{n(c)}</span>
          </button>
        ))}
      </div>
      <div
        className="bgrid"
        data-col={col}
      >
        {cols.map((c) => (
          <div
            key={c}
            className="bh"
            data-col={c}
          >
            <b>{c}</b> <span>{n(c)}</span>
            {COLUMNS[c].length > 1 && <small>{COLUMNS[c].join('·')}</small>}
          </div>
        ))}
        {rows.map(({ p, pc, you }) => {
          const pk = `${p.host}/${p.id}`,
            off = shut.has(pk),
            mine = toks.filter((x) => x.p === p)
          return [
            !one && (
              <button
                key={`h${pk}`}
                className="lane-h"
                aria-expanded={!off}
                data-lane={p.id}
                onClick={() => setUi((u) => ({ ...u, shut: off ? u.shut.filter((x) => x !== pk) : [...u.shut, pk] }))}
              >
                <span>
                  <i className="tw">▾</i>
                  <i
                    className="pc"
                    style={pcOf(pc)}
                  />
                  {p.name}
                  <small>{mine.length}</small>
                  {you && <i className="nd" />}
                </span>
              </button>
            ),
            ...(off
              ? []
              : cols.map((c) => {
                  const ck = `${pk}/${c}`,
                    back = c === 'BACKLOG' ? backlog.filter((b) => b.ids.split(' ').includes(p.id)) : [],
                    xs = mine.filter((x) => columnOf(x.f.phase) === c),
                    shown = wide.has(ck) ? xs : xs.slice(0, Math.max(0, CELL_N - back.length)),
                    more = xs.length - shown.length
                  const chip = chipOf(drag),
                    queued = (k: string) => mine.find((x) => x.k === k)?.i.state === 'queued',
                    takes =
                      c === 'QUEUE'
                      && (backlog.some((b) => chipDrag(b.origin, b.x.key) === drag && b.ids.split(' ').includes(p.id))
                        || queued(drag))
                  const drop = (before: string | null) => {
                    if (chip) enqueue(p, chip.key, before)
                    else if (queued(drag)) rank(p, drag.slice(drag.lastIndexOf('/') + 1), before)
                    setDrag('')
                  }
                  return (
                    <div
                      key={ck}
                      className={`bcell${takes ? ' takes' : ''}`}
                      data-col={c}
                      data-cell={ck}
                      onDragOver={(e) => takes && e.preventDefault()}
                      onDrop={(e) => takes && (e.preventDefault(), drop(null))}
                    >
                      {(wide.has(ck) ? back : back.slice(0, CELL_N)).map((b) => (
                        <button
                          key={b.x.key}
                          className="card tight dashed ff-card"
                          style={pcOf(b.pc)}
                          data-backlog={b.x.key}
                          draggable
                          title={t('factory.pool.dragHint')}
                          onDragStart={(e) => (
                            (e.dataTransfer.effectAllowed = 'copy'),
                            e.dataTransfer.setData('text/x-dd-enqueue', b.x.key),
                            setTimeout(() => setDrag(chipDrag(b.origin, b.x.key)))
                          )}
                          onDragEnd={() => setDrag('')}
                          onContextMenu={(e) => (e.preventDefault(), backMenu(b, { x: e.clientX, y: e.clientY }))}
                        >
                          <span className="k">
                            <i />
                            {b.x.key}
                          </span>
                          <span className="t">{b.x.title}</span>
                          <span className="ff-fl">
                            <span className="dt">tracker</span>
                          </span>
                        </button>
                      ))}
                      {shown.map((x) =>
                        card(
                          x,
                          open,
                          menu,
                          rankable(x.i)
                            ? {
                                start: () => setTimeout(() => setDrag(x.k)),
                                end: () => setDrag(''),
                                over: takes && drag !== x.k,
                                drop: (after) => {
                                  const q = queueIn(p.items, p.id).filter((y) => y.key !== drag.split('/').at(-1)),
                                    at = q.findIndex((y) => y.key === x.i.key)
                                  drop(after ? (q[at + 1]?.key ?? null) : x.i.key)
                                },
                              }
                            : undefined,
                        ),
                      )}
                      {more > 0 && (
                        <button
                          className="link bmore"
                          onClick={() => widen(ck)}
                        >
                          +{more}
                        </button>
                      )}
                      {back.length > CELL_N && !wide.has(ck) && (
                        <button
                          className="link bmore"
                          onClick={() => widen(ck)}
                        >
                          +{back.length - CELL_N}
                        </button>
                      )}
                    </div>
                  )
                })),
          ]
        })}
      </div>
      <div className="ff-week">{toastOf(toast)}</div>
    </div>
  )
}

// A board card: key, title, PHASE COND DETAIL; a queued one drags (drop: on its top half before it, else after it).
function card(
  x: Tok,
  open: Open,
  menu: Menu,
  drag?: { start: () => void; end: () => void; over: boolean; drop: (after: boolean) => void },
) {
  const half = (e: { clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY > r.top + r.height / 2
  }
  return (
    <button
      key={x.k}
      className={`card tight ff-card${tone(x.f)}`}
      style={pcOf(x.pc)}
      data-tok={x.k}
      data-key={x.i.key}
      data-state={x.i.state}
      draggable={!!drag}
      title={drag ? t('factory.dragHint') : undefined}
      onClick={() => open(x.k)}
      onContextMenu={(e) => (e.preventDefault(), menu(x.k, { x: e.clientX, y: e.clientY }))}
      onDragStart={
        drag
        && ((e) => (
          (e.dataTransfer.effectAllowed = 'move'),
          e.dataTransfer.setData('text/x-dd-rank', x.k),
          drag.start()
        ))
      }
      onDragEnd={drag?.end}
      onDragOver={drag && ((e) => drag.over && e.preventDefault())}
      onDrop={drag && ((e) => drag.over && (e.preventDefault(), e.stopPropagation(), drag.drop(half(e))))}
    >
      <span className="k">
        <i />
        {x.i.key}
      </span>
      <span className="t">{titleOf(x.i)}</span>
      {ann(x.f, true)}
    </button>
  )
}
