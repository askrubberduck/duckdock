/** @jsxImportSource react */
// The main area's split tree on screen (client/layout.ts): a node's kids in a row or a column, the shipped Resizer between
// them; the pane hosts, which keep a tab's body mounted wherever its group goes; a tab dragged onto a group.
import {
  Component,
  type CSSProperties,
  type DragEvent,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import {
  dockPane,
  groups,
  isDock,
  isPanel,
  isDockGroup,
  isGroup,
  type Group,
  type Layout,
  type Side,
  type Split,
} from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import { Resizer } from '../ui/ui.tsx'
import { type Offsets, offsetsOf, putBack } from './offsets.ts'

const MIN = 160 // px, a group's least size

type SplitProps = {
  l: Layout
  path?: number[]
  group: (g: Group, path: number[]) => ReactNode
  resize: (path: number[], at: number[]) => void
  size?: (pane: string, px?: number) => void // a dock group's height (use-panes.ts sizeDock)
}
export const SplitView = (p: SplitProps) =>
  isGroup(p.l) ? (
    p.group(p.l, p.path ?? [])
  ) : (
    <Node
      {...p}
      l={p.l}
    />
  )

// A node: its first open kid takes what the others leave; each other kid its share, dragged on its leading edge; a
// folded one (all its groups folded) its tab row; a dock group in a column its own height (px, else the stylesheet's
// .pane-kid.dock-kid), kept in px as the window changes. A drag saves the shares as fractions; a double click evens them.
// room: its size, as its observer last read it (the window's till then: a kid's Resizer measures before this node's
// own effects run).
function Node({ l, path = [], group, resize, size: sizeDock }: SplitProps & { l: Split }) {
  const ref = useRef<HTMLDivElement>(null)
  const room = useRef(0)
  const dim = l.dir === 'row' ? 'width' : 'height'
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => void (room.current = el.getBoundingClientRect()[dim]))
    ro.observe(el)
    return () => ro.disconnect()
  }, [dim])
  const size = () => room.current || (dim === 'width' ? innerWidth : innerHeight)
  const shut = l.kids.map((k) => groups(k).every((g) => g.fold)),
    fixed = l.kids.map((k, i) => !shut[i] && l.dir === 'col' && isGroup(k) && isDockGroup(k)),
    rest = Math.max(
      0,
      shut.findIndex((x, i) => !x && !fixed[i]),
    )
  // Only the default right column has a panel group above a Run group.
  const [panel, dock] = l.kids
  const autoRun =
    !path.length
    && l.dir === 'col'
    && l.kids.length === 2
    && panel
    && isGroup(panel)
    && panel.panes.every(isPanel)
    && !panel.fold
    && dock
    && isGroup(dock)
    && dock.panes.every(isDock)
    && dock.active === dockPane('run')
    && dock.px === undefined
    && !dock.fold
  const set = (i: number) => (px: number | undefined) => {
    const k = l.kids[i]!
    if (fixed[i] && isGroup(k)) return sizeDock?.(k.active, px)
    if (px === undefined)
      return resize(
        path,
        l.at.map(() => 1),
      )
    const at = l.at.map((a, j) => (j === i ? px / size() : a))
    at[rest] = Math.max(0.05, 1 - at.reduce((a, b, j) => (j === rest ? a : a + b), 0))
    resize(path, at)
  }
  return (
    <div
      ref={ref}
      className={`pane-split pane-${l.dir}`}
    >
      {l.kids.map((k, i) => (
        <div
          key={i}
          className={`pane-kid${fixed[i] && i !== rest ? ' dock-kid' : ''}${autoRun && i === 1 ? ' auto-run' : ''}`}
          style={
            shut[i]
              ? { flex: 'none' }
              : i === rest
                ? { flex: 1 }
                : fixed[i]
                  ? { height: isGroup(k) ? k.px : undefined }
                  : { flex: 'none', [dim]: `${(l.at[i] ?? 0) * 100}%` }
          }
        >
          {i > 0 && i !== rest && !shut[i] && (
            <Resizer
              edge={l.dir === 'row' ? 'left' : 'top'}
              set={set(i)}
              min={MIN}
              max={() => size() - MIN}
              label={t('pane.resize')}
            />
          )}
          <SplitView
            l={k}
            path={[...path, i]}
            group={group}
            resize={resize}
            size={sizeDock}
          />
        </div>
      ))}
    </div>
  )
}

// A split that fails to render falls back to one group (reset), the rest of the app untouched: a stored tree can never
// keep the page down.
export class SplitGuard extends Component<{ children: ReactNode; reset: () => void }, { e: boolean }> {
  override state = { e: false }
  static getDerivedStateFromError() {
    return { e: true }
  }
  override componentDidCatch(e: unknown) {
    console.error(e)
    this.props.reset()
  }
  override render() {
    return this.state.e ? null : this.props.children
  }
}

// One element for each pane body, made once: its body renders into it through a portal, and a Slot puts it where its
// group is. A move between groups, or a split around its group, moves the element; the body is not mounted again (a
// command's terminal keeps running).
const hosts = new Map<string, HTMLDivElement>()
function hostOf(k: string) {
  let h = hosts.get(k)
  if (!h) ((h = document.createElement('div')), (h.className = 'pane-host'), hosts.set(k, h))
  return h
}

// A host that leaves its place loses its boxes' scroll (a transcript's): read before a move, or as its Slot goes (a
// layout effect's cleanup runs before React removes the Slot's element), and put back after the append.
const kept = new Map<HTMLDivElement, Offsets>()

// Where keys' bodies show; enter: a press or the focus inside (a body's events reach React through its portal, not here).
export function Slot({
  keys,
  className,
  style,
  enter,
}: {
  keys: string[]
  className?: string
  style?: CSSProperties
  enter?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const shown = useRef(keys)
  shown.current = keys
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    for (const k of keys) {
      const h = hostOf(k)
      if (h.parentElement === el) continue
      const at = h.isConnected ? offsetsOf(h) : (kept.get(h) ?? [])
      el.append(h)
      putBack(at)
      kept.delete(h)
    }
  })
  useLayoutEffect(
    () => () => {
      for (const k of shown.current) kept.set(hostOf(k), offsetsOf(hostOf(k)))
    },
    [],
  )
  const go = useRef(enter)
  go.current = enter
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const on = () => go.current?.()
    el.addEventListener('pointerdown', on, true)
    el.addEventListener('focusin', on)
    return () => (el.removeEventListener('pointerdown', on, true), el.removeEventListener('focusin', on))
  }, [])
  return (
    <div
      ref={ref}
      className={className}
      style={style}
    />
  )
}

// Every body, each in its host; the ones no group shows kept mounted out of sight (another workspace's terminals).
export function PaneHosts({ bodies, parked }: { bodies: [string, ReactNode][]; parked: string[] }) {
  const mine = useRef(new Set<string>()) // another area's (the terminals' page) are not this one's to drop
  useLayoutEffect(() => {
    const live = new Set(bodies.map(([k]) => k))
    for (const k of mine.current) {
      const h = !live.has(k) && hosts.get(k)
      if (h) (h.remove(), hosts.delete(k), kept.delete(h))
    }
    mine.current = live
  })
  return (
    <Fragment key="hosts">
      {bodies.map(([k, el]) => createPortal(el, hostOf(k), k))}
      <Slot
        keys={parked}
        style={{ display: 'none' }}
      />
    </Fragment>
  )
}

// A tab that drags its pane onto a group (Drop); none without set (a phone). set after dragstart, as the sidebar's rows
// (sidebar.tsx dragWs): a render in it can end the drag at once; a drag that ends first never sets it. Esc ends it as the
// browser's own: dragend, no drop.
let starting: ReturnType<typeof setTimeout> | undefined
export const dragTab = (pane: string, set: ((p: string | null) => void) | undefined) =>
  set && {
    'data-pane': pane,
    draggable: true,
    onDragStart: (e: DragEvent) => (
      (e.dataTransfer.effectAllowed = 'move'),
      e.dataTransfer.setData('text/x-dd-pane', pane),
      (starting = setTimeout(() => set(pane)))
    ),
    onDragEnd: () => (clearTimeout(starting), set(null)),
  }

// A tab row takes a dragged pane anywhere: before or after the tab under the pointer (data-pane on its button), its close
// too; past the tabs, after the last. on: something it can take drags.
export const rowDrop = (
  on: boolean,
  overTab: (to: string | null, after: boolean) => void, // null: it left the row
  drop: (to: string, after: boolean) => void,
) => {
  if (!on) return {}
  const act = (then: typeof drop) => (e: DragEvent) => {
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-pane]')].map((el) => ({
      pane: el.dataset.pane!,
      box: el.closest('.tab')!.getBoundingClientRect(),
    }))
    const at = tabs.findLast((x) => x.box.left <= e.clientX) ?? tabs[0]
    if (!at) return
    e.preventDefault()
    then(at.pane, e.clientX > at.box.left + at.box.width / 2)
  }
  return {
    onDragOver: act(overTab),
    onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node) && overTab(null, false),
    onDrop: act(drop),
  }
}
// Where it would go, as a class of the tab it is over.
export const dropMark = (pane: string, over: { to: string; after: boolean } | null | undefined) =>
  over?.to === pane ? (over.after ? 'drop-r' : 'drop-l') : undefined

// Over a group's body for the time a tab drags (panes-split.html 3): an edge (a quarter of its side) puts the pane in a
// new group there, the centre into this group; the zone under the pointer is drawn where the pane would go, as the
// sidebar's drop target. A zone whose drop changes nothing (ok: the centre of its own group, the edge of its own lone
// group) takes none. It covers the body, so a terminal or a preview under it does not take the drag.
type Zone = Side | 'centre'
const ZONE = {
  left: 'pane.left',
  right: 'pane.right',
  top: 'pane.top',
  bottom: 'pane.bottom',
  centre: 'pane.here',
} as const
export function Drop({ ok, drop }: { ok: (z: Zone) => boolean; drop: (z: Zone) => void }) {
  const [z, setZ] = useState<Zone | null>(null)
  const zoneAt = (e: DragEvent): Zone => {
    const r = e.currentTarget.getBoundingClientRect(),
      x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height
    const [side, d] = (
      [
        ['left', x],
        ['right', 1 - x],
        ['top', y],
        ['bottom', 1 - y],
      ] as const
    ).reduce((a, b) => (b[1] < a[1] ? b : a))
    return d < 0.25 ? side : 'centre'
  }
  return (
    <div
      className="pane-drop"
      onDragOver={(e) => {
        const at = zoneAt(e)
        if (!ok(at)) return void (z && setZ(null))
        e.preventDefault()
        if (at !== z) setZ(at)
      }}
      onDragLeave={() => setZ(null)}
      onDrop={(e) => {
        e.preventDefault()
        setZ(null)
        const at = zoneAt(e)
        if (ok(at)) drop(at)
      }}
    >
      {z && <div className={`drop-overlay at-${z}`}>{t(ZONE[z])}</div>}
    </div>
  )
}
