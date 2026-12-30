// uiautomator's dump of an Android screen as elements (screens/device-tree.ts).
import { type DumpNode, withWords } from './device-tree.ts'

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
  return withWords(out)
}
