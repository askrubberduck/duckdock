// An iOS simulator's elements, as the addon reads them (screens/sim-helper.ts), as elements of a device (screens/device-tree.ts).
import { type DumpNode, withWords } from './device-tree.ts'
import type { SimNode } from './sim-helper.ts'

const ROLES: Record<string, string> = {
  Application: 'app',
  Button: 'button',
  Cell: 'cell',
  CheckBox: 'checkbox',
  Heading: 'heading',
  Image: 'image',
  Link: 'link',
  SearchField: 'textbox',
  SecureTextField: 'textbox',
  Slider: 'slider',
  StaticText: 'text',
  Switch: 'switch',
  Tab: 'tab',
  TextArea: 'textbox',
  TextField: 'textbox',
  Toggle: 'switch',
}

const CLOCK = /^\d?\d:\d\d$/,
  BAR = 40 // the status bar's texts start above this

export function readSimNodes(roots: SimNode[], app: string): DumpNode[] {
  const out: DumpNode[] = [],
    said = new Map<string, number>()
  const read = (n: SimNode, depth: number, inField: boolean) => {
    const role = ROLES[n.type] ?? n.type,
      field = role === 'textbox',
      secret = n.type === 'SecureTextField',
      label = n.AXLabel?.trim() ?? '',
      value = n.AXValue?.trim() ?? '',
      id = n.AXUniqueId ?? '',
      { x, y, width, height } = n.frame
    // what a field holds, and a control's value, change as it is used
    const sig = [app, id, n.type, label].join('|')
    said.set(sig, (said.get(sig) ?? 0) + 1)
    out.push({
      app,
      typed: inField || field,
      sig,
      depth,
      role,
      name: secret
        ? label
        : field
          ? value || label
          : role === 'switch' || !value
            ? label
            : label
              ? `${label}: ${value}`
              : value,
      words: '',
      id,
      marks: [
        ...(secret ? ['password'] : []),
        ...(role === 'switch' && value === '1' ? ['checked'] : []),
        ...(n.enabled ? [] : ['disabled']),
      ],
      px: { x, y, width, height },
    })
    for (const c of n.children) read(c, depth + 1, inField || field)
  }
  for (const r of roots) read(r, 0, false)
  // Of two alike, or one with neither name nor id, only the place tells. Another one may take that place as a list
  // scrolls, so it is known only while all else on the screen is the same. The status bar's clock is not of the app.
  const rest = Bun.hash(out.flatMap((n) => (n.px.y < BAR && CLOCK.test(n.name) ? [] : n.sig)).join('\n'))
  for (const n of out)
    if ((!n.id && n.sig.endsWith('|')) || said.get(n.sig)! > 1)
      n.sig += `|${Math.round(n.px.x)},${Math.round(n.px.y)}|${rest}`
  return withWords(out)
}
