/** @jsxImportSource react */
// Factory's two views of the same tickets (design-factory-floor §2): the Floor, stations left to right, a chip per
// ticket under its station with its COND and DETAIL (fmt.ts), the queue a stack, the release a box; the Board, the
// phases as columns, a row per project in All. A chip or a card opens the ticket card; a queued card drags to a new
// place in its project's queue (the act rank), a backlog ticket into a queue (factory.enqueue).
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'

import { COLUMNS, columnOf, type Column, type Fmt } from '../client/fmt.ts'
import { candidateOf, queueIn, titleOf } from '../client/lane.ts'
import { ageOf, MOTION_MS } from '../client/motion.ts'
import { t } from '../i18n/index.ts'
import { rankable, type FactoryItem, placeOf } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import type { FactoryProject } from './factory-parts.tsx'
import { chipDrag, chipOf } from './factory-pool.ts'
import { reduced } from './prefs.ts'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon } from './ui/icons.tsx'
import { Tabs } from './ui/ui.tsx'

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
  <span className="hstack flex-wrap gap-1">
    {phase && <span className={`badge${f.phase === 'FAILED' ? ' err' : ''}`}>{f.phase}</span>}
    {f.cond && <span className={condClass(f.cond)}>{[f.cond, f.obj].filter(Boolean).join(' ')}</span>}
    <span className="meta">{f.detail}</span>
  </span>
)
// A COND as a kit badge: YOU the human's accent, FAIL and STOP an error, WAIT a warning.
export const condClass = (c: string) =>
  c === 'YOU' ? 'badge-need' : c === 'WAIT' ? 'badge warn' : c === 'FAIL' || c === 'STOP' ? 'badge err line' : 'badge'
const pcOf = (pc: string) => ({ '--pc': pc }) as CSSProperties
// YOU keeps a neutral border: its key and tag carry the accent, so the floor's many YOUs do not all frame
const tone = (f: Fmt) => (f.cond === 'FAIL' ? ' bad' : '')
// A queued chip's or card's drag (the act rank): drop on its top half before it, else after it.
type Drag = { start: () => void; end: () => void; over: boolean; drop: (after: boolean) => void }
const half = (e: { clientY: number; currentTarget: Element }) => {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientY > r.top + r.height / 2
}

// A chip (the design's token): its key and its token (its COND, else a queued one's place or a running one's time;
// the accent already says YOU), its title, its DETAIL and project. A YOU just raised lifts (motion.ts flash). on: open in
// the inspector. A queued one drags to a new place (drag).
function chip(x: Tok, open: Open, menu: Menu, on: boolean, drag?: Drag) {
  const n =
      x.f.phase === 'QUEUE' && (!x.f.cond || x.f.cond === 'YOU') ? queueIn(x.p.items, x.p.id).indexOf(x.i) + 1 : 0,
    word = [x.f.cond !== 'YOU' && x.f.cond?.toLowerCase(), x.f.obj].filter(Boolean).join(' ')
  return (
    <button
      key={x.k}
      className={`tok${tone(x.f)}${on ? ' on' : ''}${x.f.cond === 'YOU' && ageOf('flash', x.k) < MOTION_MS ? ' lift' : ''}`}
      style={pcOf(x.pc)}
      data-tok={x.k}
      data-key={x.i.key}
      data-state={placeOf(x.i)}
      title={drag ? t('factory.dragHint') : `${x.i.key} · ${x.p.name}: ${titleOf(x.i)}`}
      draggable={!!drag}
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
      onDrop={drag && ((e) => drag.over && (e.preventDefault(), drag.drop(half(e))))}
    >
      <span className="tok-top">
        <span className="hstack gap-1">
          {drag && (
            <span className="drag-handle">
              <Icon
                name="grip"
                size={12}
              />
            </span>
          )}
          <span className={`meta${x.f.cond === 'YOU' ? ' accent' : ''}`}>{x.i.key}</span>
        </span>
        <span className="meta">
          {n > 0 ? (
            `#${n}`
          ) : columnOf(x.f.phase) === 'WORK' && !x.f.cond ? (
            <Elapsed
              from={x.i.updatedAt}
              short
            />
          ) : (
            word
          )}
        </span>
      </span>
      <span className={`xs trunc${on ? ' strong' : ''}`}>{titleOf(x.i)}</span>
      <span className="meta trunc">
        {[x.f.detail === `#${n} in queue` ? '' : x.f.detail, x.p.name].filter(Boolean).join(' · ')}
      </span>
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

// The design's six columns (factory.html), each the stations it holds, its dot while it holds tickets. A column of
// several shows each station's tickets under its name. Only the Floor groups: the state model and the Board do not.
const FLOOR = [
  ['Queue', ['QUEUE'], 'hollow'],
  ['Build', ['BUILD'], 'ok'],
  ['Check', ['CHECK'], 'ok'],
  ['Inspect', ['INSPECT'], 'ok'],
  ['Gate', ['GATE', 'REVIEW'], 'accent'],
  ['Release', ['MERGE', 'HELD', 'RELEASE'], 'gh-success'],
] as const

// The Floor: the columns in a row (fewer on a tablet, down on a phone), each its chips; the queue a stack of one and
// "+N"; the release a box a project (its candidate's keys, else its last tag). sel: the ticket open in the inspector.
type FloorUi = { all: boolean; drag?: string } // the queue's stack opened; a queued chip's k while it drags
export function floor({
  ui,
  setUi,
  toks,
  projects,
  sel,
  open,
  menu,
  openRelease,
  rank,
  stopped,
}: {
  ui: FloorUi
  setUi: (ui: FloorUi) => void
  toks: Tok[]
  projects: { p: FactoryProject; pc: string }[]
  sel: string
  open: Open
  menu: Menu
  openRelease: (p: FactoryProject) => void
  rank: (host: string, i: FactoryItem, before: string | null) => void
  stopped: boolean
}) {
  const { all, drag = '' } = ui,
    dragged = toks.find((x) => x.k === drag)
  // a queued chip drops onto another of its project's queue: before it or after it
  const dragOf = (x: Tok): Drag | undefined =>
    rankable(x.i)
      ? {
          start: () => setTimeout(() => setUi({ all, drag: x.k })),
          end: () => setUi({ all }),
          over: !!dragged && dragged.p === x.p && dragged !== x,
          drop: (after) => {
            const q = queueIn(x.p.items, x.p.id).filter((y) => y !== dragged!.i),
              at = q.indexOf(x.i)
            rank(x.p.host, dragged!.i, after ? (q[at + 1]?.key ?? null) : x.i.key)
            setUi({ all })
          },
        }
      : undefined
  const at = (s: string) => toks.filter((x) => x.f.phase === s) // the queue in its order: the screen's
  const boxes = projects.filter(({ p }) => candidateOf(p.items).length || p.releases?.tags.length)
  return (
    <div
      className="stations"
      data-floor
    >
      {FLOOR.map(([name, ss, dot]) => {
        const n = ss.reduce((n, s) => n + at(s).length, 0),
          on = n > 0 || (name === 'Release' && boxes.length > 0),
          busy = ss.some((s) => columnOf(s) === 'WORK' && at(s).some((x) => !x.f.cond)),
          groups = ss.filter((s) => at(s).length > 0 || (s === 'RELEASE' && boxes.length > 0)).length // a label each when 2+
        return (
          <section
            key={name}
            className={`stn${on ? ' active' : ''}${name === 'Gate' && on ? ' gate' : ''}${stopped && name !== 'Gate' ? ' halt' : ''}`}
            aria-label={name}
            data-col={name}
          >
            <div className="stn-h">
              <span className="nm">
                <span className={`dot${on ? ` ${dot}` : ''}`} />
                {name}
                {busy && !stopped && <i className="lp" />}
              </span>
              <span className="meta">{n}</span>
            </div>
            {!on && <span className="xs faint">{t('factory.floor.idle')}</span>}
            {ss.map((s) => {
              const xs = at(s),
                stack = s === 'QUEUE' && !all && !drag && xs.length > 1, // its head; the next ones under its "+N"; a drag opens it
                q = stack ? xs.slice(0, 1) : s === 'RELEASE' ? [] : xs, // the release's: keys in its box
                bs = s === 'RELEASE' ? boxes : []
              return (
                <div
                  key={s}
                  className={`vstack${stopped && s !== 'GATE' ? ' halt' : ''}`}
                  data-station={s}
                >
                  {groups > 1 && (xs.length > 0 || bs.length > 0) && (
                    <span className="section-label">{s.toLowerCase()}</span>
                  )}
                  {q.map((x) => chip(x, open, menu, x.k === sel, s === 'QUEUE' ? dragOf(x) : undefined))}
                  {s === 'QUEUE' && !drag && xs.length > 1 && (
                    <button
                      className="btn ghost sm"
                      aria-expanded={all}
                      onClick={() => setUi({ all: !all })}
                    >
                      {all ? '−' : t('factory.floor.more', { n: xs.length - 1 })}
                    </button>
                  )}
                  {bs.map(({ p, pc }) =>
                    releaseBox(
                      p,
                      pc,
                      toks.find((x) => x.p === p && x.f.phase === 'RELEASE')?.f,
                      () => openRelease(p),
                      open,
                      menu,
                    ),
                  )}
                </div>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}
export const toastOf = (text: string) => (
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
      className={`tok${f ? tone(f) : ''}`}
      style={pcOf(pc)}
      data-release={p.id}
    >
      <span className="tok-top">
        <span className="meta">{p.name}</span>
        <button
          className={`link meta${last && ageOf('tag', `${p.host}/${p.id}/${last.tag}`) < MOTION_MS ? ' fresh' : ''}`}
          aria-haspopup="dialog"
          onClick={open}
        >
          {tag}
        </button>
      </span>
      {runs.length > 0 ? (
        <span className="hstack flex-wrap gap-1">
          {runs.map((i) => (
            <button
              key={i.key}
              className={`chip${ageOf('join', `${p.host}/${p.id}/${i.key}`) < MOTION_MS ? ' in' : ''}`}
              data-tok={`${p.host}/${p.id}/${i.key}`}
              data-key={i.key}
              data-state={placeOf(i)}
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
        last && <span className="xs">KEPT {last.n}</span>
      )}
      {f && (
        <span className={`meta trunc${f.cond === 'YOU' ? ' accent' : ''}`}>
          {[f.cond, f.obj, f.detail].filter(Boolean).join(' ')}
        </span>
      )}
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
}: {
  ui: BoardUi
  setUi: (f: (ui: BoardUi) => BoardUi) => void
  toks: Tok[]
  backlog: Back[]
  rows: { p: FactoryProject; pc: string; you: boolean }[]
  open: Open
  menu: Menu
  rank: (host: string, i: FactoryItem, before: string | null) => void
  enqueue: (p: FactoryProject, key: string, before: string | null) => void
  backMenu: (b: Back, at: { x: number; y: number }) => void // a backlog ticket's: into a queue, without a drag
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
      className="vstack"
      data-board
    >
      <Tabs data-cols>
        {cols.map((c) => (
          <button
            key={c}
            role="tab"
            className={`tab mono${c === col ? ' on' : ''}`}
            aria-selected={c === col}
            onClick={() => setUi((u) => ({ ...u, col: c }))}
          >
            {c}
            <span className="meta">{n(c)}</span>
          </button>
        ))}
      </Tabs>
      <div
        className="bgrid"
        data-col={col}
      >
        {cols.map((c) => (
          <div
            key={c}
            className="col-h"
            data-col={c}
          >
            {c}
            <span className="meta">{n(c)}</span>
            {COLUMNS[c].length > 1 && <span className="meta">{COLUMNS[c].join('·')}</span>}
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
                className="fold-row strong"
                aria-expanded={!off}
                data-lane={p.id}
                onClick={() => setUi((u) => ({ ...u, shut: off ? u.shut.filter((x) => x !== pk) : [...u.shut, pk] }))}
              >
                <span className="faint">{off ? '▸' : '▾'}</span>
                <i
                  className="pc"
                  style={pcOf(pc)}
                />
                <span className="ink">{p.name}</span>
                <span className="meta">{mine.length}</span>
                {you && (
                  <span
                    className="dot accent"
                    role="img"
                    aria-label={t('factory.journal.needs')}
                    title={t('factory.journal.needs')}
                  />
                )}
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
                    queued = (k: string) => mine.find((x) => x.k === k && placeOf(x.i) === 'queued')?.i,
                    takes =
                      c === 'QUEUE'
                      && (backlog.some((b) => chipDrag(b.origin, b.x.key) === drag && b.ids.split(' ').includes(p.id))
                        || queued(drag))
                  const drop = (before: string | null) => {
                    const dragged = queued(drag)
                    if (chip) enqueue(p, chip.key, before)
                    else if (dragged) rank(p.host, dragged, before)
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
                          className="card tight dashed"
                          style={pcOf(b.pc)}
                          data-backlog={b.x.key}
                          aria-haspopup="menu"
                          draggable
                          title={t('factory.pool.dragHint')}
                          onDragStart={(e) => (
                            (e.dataTransfer.effectAllowed = 'copy'),
                            e.dataTransfer.setData('text/x-dd-enqueue', b.x.key),
                            setTimeout(() => setDrag(chipDrag(b.origin, b.x.key)))
                          )}
                          onDragEnd={() => setDrag('')}
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect()
                            backMenu(b, { x: r.left, y: r.bottom })
                          }}
                          onContextMenu={(e) => (e.preventDefault(), backMenu(b, { x: e.clientX, y: e.clientY }))}
                        >
                          <span className="hstack meta">
                            <i className="pc" />
                            {b.x.key}
                          </span>
                          <span className="wcard-title">{b.x.title}</span>
                          <span className="meta">tracker</span>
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
                                over: !!takes && drag !== x.k,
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
                          className="btn ghost sm"
                          onClick={() => widen(ck)}
                        >
                          +{more}
                        </button>
                      )}
                      {back.length > CELL_N && !wide.has(ck) && (
                        <button
                          className="btn ghost sm"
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
    </div>
  )
}

// A board card: key, title, PHASE COND DETAIL; a queued one drags (drop: on its top half before it, else after it).
function card(x: Tok, open: Open, menu: Menu, drag?: Drag) {
  return (
    <button
      key={x.k}
      className={`card tight${tone(x.f)}`}
      style={pcOf(x.pc)}
      data-tok={x.k}
      data-key={x.i.key}
      data-state={placeOf(x.i)}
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
      <span className="hstack meta">
        <i className="pc" />
        <span className={x.f.cond === 'YOU' ? 'accent' : undefined}>{x.i.key}</span>
      </span>
      <span className="wcard-title">{titleOf(x.i)}</span>
      {ann(x.f, true)}
    </button>
  )
}
