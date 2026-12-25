// The elements of an Android screen as an agent reads them: uiautomator's dump as lines with refs.
import { HostError, type ScreenRect } from '../protocol.ts'

const TREE_MAX = 40_000, // characters: about 10k tokens
  TEXT_MAX = 500 // of one name
export interface DumpNode {
  app: string // its package: the notification shade is another one's
  typed: boolean // what a field holds, the field itself too
  sig: string // tells the element apart from any other of the screen, now and in a later dump
  depth: number
  role: string
  name: string
  words: string // of the elements in it, for one with no name
  id: string
  marks: string[]
  px: ScreenRect
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (s: string) =>
  s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? all
    const n = hex ? parseInt(hex, 16) : Number(dec)
    return n <= 0x10ffff ? String.fromCodePoint(n) : all
  })
const ROLES: Record<string, string> = {
  Button: 'button',
  ImageButton: 'button',
  CheckBox: 'checkbox',
  RadioButton: 'radio',
  Switch: 'switch',
  Spinner: 'combobox',
  SeekBar: 'slider',
  ImageView: 'image',
  TextView: 'text',
  WebView: 'webpage',
}

export function readDump(xml: string): DumpNode[] {
  const out: DumpNode[] = [],
    path: string[] = [] // of the open nodes
  let field = Infinity // the depth of the open field
  for (const [tag, attrs = '', shut] of xml.matchAll(/<node((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>|<\/node>/g)) {
    if (tag === '</node>') {
      path.pop()
      continue
    }
    const a = new Map(Array.from(attrs.matchAll(/([\w-]+)="([^"]*)"/g), (m) => [m[1]!, plain(m[2]!)])),
      get = (k: string) => a.get(k) ?? '',
      is = (k: string) => get(k) === 'true',
      kind = get('class').split('.').at(-1)!,
      role = /(EditText|AutoCompleteTextView)$/.test(kind)
        ? 'textbox'
        : (ROLES[kind] ?? (is('clickable') ? 'button' : kind)),
      [x = 0, y = 0, right = 0, bottom = 0] = (get('bounds').match(/-?\d+/g) ?? []).map(Number)
    path.push(`${get('index')}${kind}`)
    const secret = is('password'),
      name = secret ? '' : get('text') || get('content-desc')
    if (path.length <= field) field = role === 'textbox' ? path.length : Infinity
    out.push({
      app: get('package'),
      typed: field < Infinity,
      // what a field holds changes as it is typed into
      sig: [get('package'), get('resource-id'), path.join('/'), role === 'textbox' ? '' : name].join('|'),
      depth: path.length - 1,
      role,
      name,
      words: '',
      id: get('resource-id').split('/').at(-1)!,
      marks: [
        ...(secret ? ['password'] : []),
        ...['checked', 'selected', 'focused', 'scrollable'].filter(is),
        ...(get('enabled') === 'false' ? ['disabled'] : []),
        ...(is('clickable') && role !== 'button' ? ['clickable'] : []),
      ],
      px: { x, y, width: right - x, height: bottom - y },
    })
    if (shut) path.pop()
  }
  // A row has its words in elements of its own: without them it would pass for the row that takes its place.
  out.forEach((n, i) => {
    if (n.name || n.role === 'textbox') return
    const inner: string[] = []
    for (let j = i + 1; j < out.length && out[j]!.depth > n.depth; j++)
      if (!out[j]!.typed && out[j]!.name) inner.push(out[j]!.name)
    n.words = inner.join(' · ')
    if (n.role === 'button' || n.marks.includes('clickable')) n.sig += `|${n.words}`
  })
  return out
}

// The refs of one screen. A ref is never another element's: one that the newest dump lacks, or has twice, is gone.
export function createRefs(dump: () => Promise<DumpNode[]>) {
  let last = 0
  const bySig = new Map<string, string>(),
    refs = new Map<string, string>()
  const gone = (ref: string) => new HostError('stale', `${ref} is not on the screen now: look again`)
  const find = async (ref: string) => {
    const sig = refs.get(ref),
      hit = sig === undefined ? [] : (await dump()).filter((n) => n.sig === sig)
    if (hit.length !== 1 || hit[0]!.px.width < 1 || hit[0]!.px.height < 1) throw gone(ref)
    return hit[0]!
  }
  return {
    find,
    // What an act would hit now, for the human who is asked about it: the ref's element, else the one at the place, else
    // the one that has the focus. sig: the same later only if nothing else took its place.
    async target({ ref, px }: { ref?: string; px?: { x: number; y: number } }) {
      const all = ref === undefined ? await dump() : [await find(ref)],
        on = ({ px: r }: DumpNode) =>
          !!px && px.x >= r.x && px.y >= r.y && px.x < r.x + r.width && px.y < r.y + r.height,
        // the last one drawn there is on top
        n =
          ref !== undefined
            ? all[0]!
            : px
              ? all.findLast(on)
              : (all.findLast((x) => x.marks.includes('focused')) ?? all[0])
      if (!n) throw new HostError('stale', 'nothing is there on the screen now: look again')
      const words = (n.name || n.words).slice(0, 200)
      return {
        sig: n.sig,
        label: [n.role, words && JSON.stringify(words), n.id && `id=${n.id}`].filter(Boolean).join(' '),
      }
    },
    async tree(clean: <T>(v: T) => T, under?: string) {
      const all = await dump()
      let nodes = all
      if (under !== undefined) {
        const at = all.findIndex((n) => n.sig === refs.get(under))
        if (at < 0) throw gone(under)
        const end = all.findIndex((n, i) => i > at && n.depth <= all[at]!.depth)
        nodes = all.slice(at, end < 0 ? undefined : end)
      }
      const lines: string[] = [],
        open: number[] = [] // the depths of the said ones above
      let size = 0,
        left = 0
      for (const n of nodes) {
        while (open.length && open.at(-1)! >= n.depth) open.pop()
        if (!n.name && !n.marks.some((m) => m !== 'disabled') && n.role !== 'textbox' && n.role !== 'button') continue
        let ref = bySig.get(n.sig)
        if (!ref) (bySig.set(n.sig, (ref = `e${++last}`)), refs.set(ref, n.sig))
        const name = clean(n.name),
          line = [
            `${'  '.repeat(open.length)}${ref} ${n.role}`,
            // on one line and in quotes: an app's text cannot pass for a line of the tree
            ...(name ? [JSON.stringify(name.length > TEXT_MAX ? `${name.slice(0, TEXT_MAX)}…` : name)] : []),
            ...(n.id ? [`id=${n.id}`] : []),
            ...n.marks,
          ].join(' ')
        open.push(n.depth)
        if (left || size + line.length > TREE_MAX) {
          left++
          continue
        }
        size += line.length + 1
        lines.push(line)
      }
      if (left) lines.push(`(${left} more lines are left out: give ref to read what is under one element)`)
      return lines.join('\n')
    },
  }
}
