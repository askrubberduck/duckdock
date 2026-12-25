// The elements of an Android screen that the human comments on (ScreenSpot), and where each stands in a later dump.
// uiautomator tells no app's screen from another and gives no lasting name: an element is the same only if its words
// are. One with no words is a part of the nearest one that has them. Better no pin than one on another element.
import type { ScreenAt, ScreenPin, ScreenPins, ScreenRect, ScreenSpot } from '../protocol.ts'
import type { DumpNode } from './android-tree.ts'
import { cutWords, spotOf } from './screen-pins.ts'

const WORDS_MAX = 200, // params-screen-schema.ts screenPin
  LOST = 'none' // a pin's css: its place cannot be kept, so it never shows
type Picture = { width: number; height: number; density: number } // density: the device's pixels in one of the picture's

function pinOf(n: DumpNode): ScreenPin {
  const said = (s: string) => (n.typed ? '' : cutWords(s, WORDS_MAX)), // what was typed may be a secret
    id = cutWords(n.id, WORDS_MAX),
    name = said(n.name),
    text = said(n.words)
  return {
    tag: n.role.slice(0, 60) || 'node',
    role: n.role.slice(0, 40) || 'node',
    ...(id && { id }),
    ...(name && { name }),
    ...(text && { text }),
    css: 'app', // no way to it: a list that scrolls puts another row there
    kin: '1',
    only: [],
  }
}
const keyOf = (p: ScreenPin) => JSON.stringify([p.role, p.id, p.name, p.text])
// The app's elements that can be told from all others, by what tells them. A field goes by its id, the root as it is.
function tellable(nodes: DumpNode[], app: string) {
  const all = new Map<string, DumpNode | null>() // null: there are two
  for (const [i, n] of nodes.entries()) {
    const p = pinOf(n)
    if (n.app !== app || !(p.name || p.text || !n.depth || (n.role === 'textbox' && p.id))) continue
    const had = all.get(keyOf(p))
    if (had && nodes.slice(nodes.indexOf(had) + 1, i).every((x) => x.depth > had.depth) && n.depth > had.depth) continue // a layout in its like: one for the human
    all.set(keyOf(p), had === undefined ? n : null)
  }
  return all
}
const scaled = (r: ScreenRect, k: number) => ({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k })

export function pinAt(
  nodes: DumpNode[],
  { x, y, width = 0, height = 0 }: Omit<ScreenAt, 'do' | 'n'>,
  { density, ...size }: Picture,
  app: string,
): ScreenSpot['found'] {
  const at = scaled({ x, y, width, height }, density),
    there = nodes.filter(
      ({ app: its, px: r }) =>
        its === app
        && at.x >= r.x
        && at.y >= r.y
        && at.x + at.width <= r.x + r.width
        && at.y + at.height <= r.y + r.height,
    )
  // The last one is on top. A layout may lie over the others and show nothing there: its role is its class, in capitals.
  const top =
    there.findLast((n) => (n.name && !n.typed) || /^[a-z]/.test(n.role)) ?? there.findLast((n) => n.words) ?? there[0]
  if (!top) return
  const told = new Set(tellable(nodes, app).values())
  let i = nodes.indexOf(top),
    scrolls = false // what is between them moves in it
  for (let { depth } = top; !told.has(nodes[i]!); depth = nodes[i]!.depth) {
    scrolls ||= nodes[i]!.marks.includes('scrollable')
    do i--
    while (i >= 0 && nodes[i]!.depth >= depth)
    if (i < 0) return
  }
  const n = nodes[i]!,
    pin = pinOf(n),
    box = scaled(n.px, 1 / density),
    rect = width ? { x, y, width, height } : scaled(top.px, 1 / density)
  if (width || n !== top) {
    const words = n.name || n.words,
      whole = n.role === 'textbox' || (!!words && cutWords(words, WORDS_MAX) === cutWords(words, Infinity))
    if (whole && !scrolls && !n.marks.includes('scrollable'))
      pin.part = { ...rect, x: rect.x - box.x, y: rect.y - box.y }
    else pin.css = LOST
  }
  const { role, id, name, text } = pin
  const on = n !== top && { on: { role: top.role, ...(top.id && { id: top.id }) } }
  return spotOf(pin, rect, { app, role, id, name, text, ...on }, size)
}

// Where each stands in the picture; with no width if it is not on the screen now, or cannot be told from another.
export function placesOf(
  nodes: DumpNode[],
  pins: { id: string; pin: ScreenPin }[],
  density: number,
  app: string,
): ScreenPins {
  const all = tellable(nodes, app)
  return Object.fromEntries(
    pins.map(({ id, pin }) => {
      const n = pin.css !== LOST && all.get(keyOf(pin))
      if (!n) return [id, { x: 0, y: 0, width: 0, height: 0 }]
      const r = scaled(n.px, 1 / density)
      return [id, pin.part ? { ...pin.part, x: r.x + pin.part.x, y: r.y + pin.part.y } : r]
    }),
  )
}
