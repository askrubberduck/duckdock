// What an agent reads of a page and does on it (screens/screens.ts ScreenHands), over CDP: the accessibility tree with a ref for
// each element, the console and the network, and clicks, text and keys that land on a ref.
import { HostError, type ScreenDo, type ScreenLog } from '../../protocol.ts'
import type { ScreenAct } from './screens.ts'

const TREE_MAX = 40_000, // characters: about 10k tokens
  TEXT_MAX = 500, // of one name or value
  LOGS_MAX = 300,
  REQUESTS_MAX = 100, // of them, that went well
  SHOWN_MAX = 100, // that a viewer gets at once
  LOG_MAX = 1500, // characters of one; kept twice as long, so that a secret at the cut is whole when it is redacted
  ASKS_MAX = 1000, // requests on the way
  STILL_MS = 50, // an element that stands so long where it was is at rest
  MOVES_MAX = 20 // looks at one that does not

type AxValue = { value?: unknown }
type AxNode = {
  nodeId: string
  parentId?: string
  childIds?: string[]
  ignored: boolean
  role?: AxValue
  name?: AxValue
  value?: AxValue
  properties?: { name: string; value: AxValue }[]
  backendDOMNodeId?: number
}
type Remote = { type: string; value?: unknown; description?: string; preview?: Preview }
type Preview = { subtype?: string; properties: { name: string; value?: string; type: string }[]; overflow: boolean }
type Place = { url?: string; lineNumber: number }
type Point = { x: number; y: number }

// In the page's isolated world. fill: puts the focus in a field with its content selected, for the text to replace it;
// 'done': the field took the text whole (a list, a date). over: what a click there would hit instead, null when it hits el.
const FILL = `function (text) {
  const e = this.nodeType === 1 ? this : this.parentElement
  if (!e || e.matches(':disabled') || e.readOnly) return 'no'
  const tell = () => { for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true })) }
  if (e.tagName === 'SELECT') {
    const o = [...e.options], x = o.find((o) => o.label.trim() === text.trim()) ?? o.find((o) => o.value === text)
    if (!x) return 'none'
    e.value = x.value
    x.selected = true
    tell()
    return 'done'
  }
  if (e.tagName === 'INPUT') {
    if (/^(button|submit|reset|checkbox|radio|file|image|hidden)$/.test(e.type)) return 'no'
    if (/^(date|time|month|week|datetime-local|range|color)$/.test(e.type)) {
      e.focus()
      e.value = text
      tell()
      return e.value === text ? 'done' : 'none'
    }
  } else if (e.tagName !== 'TEXTAREA' && !e.isContentEditable) return 'no'
  e.focus()
  const has = e.getRootNode().activeElement // the page may send the focus elsewhere: the text would go there
  if (has !== e && !(e.isContentEditable && has?.contains(e))) return 'no'
  if (e.isContentEditable) getSelection().selectAllChildren(e)
  else e.select()
  return 'type'
}`
const MIDDLE = `function () {
  const e = this.nodeType === 1 ? this : this.parentElement
  e?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
}`
const OVER = `function (hit) {
  const e = this.nodeType === 1 ? this : this.parentElement, h = hit.nodeType === 1 ? hit : hit.parentElement
  if (!e || !h) return null
  const inside = (a, b) => { for (let x = b; x; x = x.parentNode ?? x.host) if (x === a) return true }
  if (inside(e, h) || inside(h, e) || h.closest('label')?.control === e) return null
  return { tag: h.tagName.toLowerCase(), id: h.id }
}`

const KEYS: Record<string, [code: string, keyCode: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  Space: ['Space', 32, ' '],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  End: ['End', 35],
  Home: ['Home', 36],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
}
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
// "Control+Shift+a" as the input of its press: Chrome counts a modifier with no key of its own.
function pressOf(chord: string): ScreenAct & { do: 'key' } {
  const parts = chord === '+' ? ['+'] : chord.split('+'),
    name = parts.pop()!,
    mods = parts.reduce((n, m) => n | (MODS[m] ?? 0), 0),
    f = /^F([1-9]|1[0-2])$/.exec(name),
    known = KEYS[name] ?? (f && ([name, 111 + Number(f[1])] as const))
  if (parts.some((m) => !MODS[m]) || (!known && [...name].length !== 1))
    throw new Error(`key: no key ${JSON.stringify(chord)}; name one as Enter, Escape, ArrowDown, a or Control+a`)
  const [code, keyCode, text] = known ?? [
    /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : '',
    /[a-z\d]/i.test(name) ? name.toUpperCase().charCodeAt(0) : 0,
    name,
  ]
  const types = text && !(mods & ~MODS.Shift!)
  return {
    do: 'key',
    type: 'down',
    key: name === 'Space' ? ' ' : name,
    code,
    keyCode,
    mods,
    ...(types && { text }),
  }
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)
const str = (v: AxValue | undefined) => (v?.value === undefined || v.value === null ? '' : String(v.value)).trim()
// On one line and in quotes: a page's text cannot pass for a line of the tree.
const quoted = (s: string) => JSON.stringify(cut(s, TEXT_MAX))
const SAID = new Set(['checked', 'pressed', 'selected', 'expanded', 'disabled', 'required', 'focused', 'level'])
// Roles whose name is made of what they hold: that text is said already.
const NAMED =
  /^(button|link|heading|option|menuitem\w*|tab|checkbox|radio|switch|treeitem|cell|gridcell|columnheader|rowheader|row|LabelText)$/
const PASS = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'ListMarker', 'RootWebArea', ''])

const told = (x: Remote): string => {
  if (x.preview)
    return x.preview.subtype === 'error'
      ? (x.description ?? '')
      : `{${x.preview.properties.map((p) => `${p.name}: ${p.value ?? p.type}`).join(', ')}${x.preview.overflow ? ', …' : ''}}`
  return x.value === undefined
    ? (x.description ?? x.type)
    : typeof x.value === 'string'
      ? x.value
      : JSON.stringify(x.value)
}
// A sign-in's code or token in an address is no agent's to read.
export const hushed = (url: string) =>
  url.replace(/([?&#][^=&#]*(?:code|token|secret|passw|key|sig|session|auth)[^=&#]*=)[^&#]+/gi, '$1…')
const from = (p: Place | undefined) => (p?.url ? ` (${p.url}:${p.lineNumber + 1})` : '')

export function createHands(o: {
  call: <R = unknown>(method: string, params?: object) => Promise<R>
  main: string // the tab's own frame
  act: (a: ScreenAct) => void
  picture: (p: Point) => Point // a place in the page's pixels, in the picture's
  middle: () => Point // of the picture
  logged: () => void // a new line
}) {
  // An element keeps its ref while the page has it, and a ref is never another element's.
  let last = 0
  const refs = new Map<string, { node: number; frame: string }>(),
    byNode = new Map<number, string>()
  const worlds = new Map<string, number>(), // a frame's isolated world
    logs: (ScreenLog & { n: number })[] = [],
    asks = new Map<string, { what: string; type?: string }>()
  let lines = 0, // ever
    errors = 0 // of this page
  const log = (kind: ScreenLog['kind'], text: string) => {
    logs.push({ n: lines++, kind, text: cut(text, 2 * LOG_MAX) })
    // a page that polls pushes no error out: its requests make room for each other
    const asked = kind === 'request' ? logs.filter((l) => l.kind === kind) : []
    if (asked.length > REQUESTS_MAX) logs.splice(logs.indexOf(asked[0]!), 1)
    else if (logs.length > LOGS_MAX) logs.shift()
    if (kind === 'page') errors = 0
    else if (kind === 'error' || kind === 'failed') errors++
    o.logged()
  }

  const refOf = (node: number, frame: string) => {
    const was = byNode.get(node)
    if (was) return was
    const ref = `e${++last}`
    refs.set(ref, { node, frame })
    byNode.set(node, ref)
    return ref
  }
  const gone = (ref: string) =>
    new HostError('stale', `no element ${ref} on the page now: screen_look gives the elements of now`)
  const found = (ref: string) => {
    const x = refs.get(ref)
    if (!x) throw gone(ref)
    return x
  }

  let page = 0 // counts the pages: what was read of the last one is old
  // clean: takes the secrets out, before anything is cut or quoted.
  async function tree(clean: <T>(v: T) => T, under?: string): Promise<string> {
    const mine = page,
      seen = new Set<string>()
    const lines: string[] = []
    let size = 0,
      left = 0 // lines past TREE_MAX
    const say = (line: string) => {
      if (left || size + line.length > TREE_MAX) return void left++
      size += line.length + 1
      lines.push(line)
    }
    const frame = async (id: string, depth: number, start?: number) => {
      const nodes = clean((await o.call<{ nodes: AxNode[] }>('Accessibility.getFullAXTree', { frameId: id })).nodes),
        all = new Map(nodes.map((n) => [n.nodeId, n]))
      const walk = async (n: AxNode, depth: number, above: { name: string; whole: boolean }) => {
        if (page !== mine) return // what it adds now would be of another page
        const role = str(n.role),
          name = str(n.name)
        let next = depth,
          said = above
        const text = role === 'StaticText'
        if (
          !n.ignored
          && !PASS.has(role)
          && n.backendDOMNodeId
          && !(text && (!name || above.name === name || (above.whole && above.name.includes(name))))
        ) {
          const ref = refOf(n.backendDOMNodeId, id),
            value = str(n.value)
          seen.add(ref)
          const props = (n.properties ?? []).flatMap((p) => {
            const v = str(p.value)
            if (p.name === 'url') return v ? [`url=${cut(hushed(v), 200)}`] : []
            if (!SAID.has(p.name) || v === 'false' || (p.name === 'level' && role !== 'heading')) return []
            return [v === 'true' ? p.name : `${p.name}=${v}`]
          })
          if (n.properties?.some((p) => p.name === 'expanded' && p.value.value === false)) props.push('collapsed')
          say(
            [
              `${'  '.repeat(depth)}${ref} ${text ? 'text' : role}`,
              ...(name ? [quoted(name)] : []),
              ...(value && value !== name ? [`value=${quoted(value)}`] : []),
              ...props,
            ].join(' '),
          )
          next = depth + 1
          said = { name: name || above.name, whole: name ? NAMED.test(role) : above.whole }
          if (role === 'Iframe') {
            const d = await o
              .call<{ node: { frameId?: string } }>('DOM.describeNode', { backendNodeId: n.backendDOMNodeId })
              .catch(() => undefined)
            if (d?.node.frameId)
              await frame(d.node.frameId, next).catch(() =>
                say(`${'  '.repeat(next)}(a page of another site: not readable here, click it by x and y)`),
              )
          }
        }
        for (const c of n.childIds ?? []) {
          const x = all.get(c)
          if (x) await walk(x, next, said)
        }
      }
      const top = start === undefined ? nodes.find((n) => !n.parentId) : nodes.find((n) => n.backendDOMNodeId === start)
      if (top) await walk(top, depth, { name: '', whole: false })
      else if (start !== undefined) throw gone(under!)
    }
    const at = under === undefined ? undefined : found(under)
    await frame(at?.frame ?? o.main, 0, at?.node)
    if (page !== mine) return tree(clean, under)
    // an element that left the page: its ref goes
    if (!at) for (const [ref, x] of refs) if (!seen.has(ref)) (refs.delete(ref), byNode.delete(x.node))
    if (left) lines.push(`(${left} more lines are left out: give ref to read what is under one element)`)
    return lines.join('\n')
  }

  const inWorld = async <R>(ref: string, body: string, ...args: ({ value: string } | { node: number })[]) => {
    const { node, frame } = found(ref),
      world = worlds.get(frame)
    if (world === undefined) throw gone(ref) // never in the page's own world
    const object = async (backendNodeId: number) =>
      (
        await o.call<{ object: { objectId: string } }>('DOM.resolveNode', {
          backendNodeId,
          executionContextId: world,
          objectGroup: 'agent',
        })
      ).object
    const own = await object(node).catch(() => {
      throw gone(ref)
    })
    const r = await o.call<{ result: { value: R } }>('Runtime.callFunctionOn', {
      functionDeclaration: body,
      objectId: own.objectId,
      arguments: await Promise.all(args.map(async (a) => ('node' in a ? object(a.node) : a))),
      returnByValue: true,
    })
    return r.result.value
  }
  // Where the element is once the page has scrolled to it and it stands still: its middle, in the page's pixels.
  const placeOf = async (ref: string): Promise<Point> => {
    const { node } = found(ref)
    await inWorld(ref, 'function () {}') // it may have left the page
    await o.call('DOM.scrollIntoViewIfNeeded', { backendNodeId: node }).catch(() => {
      throw new HostError('stale', `${ref} is not shown on the page now`)
    })
    let was = ''
    for (let i = 0; i < MOVES_MAX; i++) {
      const { quads } = await o
        .call<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId: node })
        .catch(() => ({ quads: [] }))
      const q = quads.find((q) => Math.abs((q[2]! - q[0]!) * (q[5]! - q[1]!)) >= 1)
      if (!q) throw new HostError('stale', `${ref} is not shown on the page now`)
      if (String(q) === was) return { x: (q[0]! + q[4]!) / 2, y: (q[1]! + q[5]!) / 2 }
      was = String(q)
      await Bun.sleep(STILL_MS)
    }
    throw new Error(`${ref} does not stop moving: click it by x and y`)
  }
  // What a click at p would hit instead of ref, if not it.
  const over = async (ref: string, p: Point) => {
    const { cssVisualViewport: v } = await o.call<{ cssVisualViewport: { pageX: number; pageY: number } }>(
      'Page.getLayoutMetrics',
    )
    const hit = await o
      .call<{ backendNodeId: number; frameId: string }>('DOM.getNodeForLocation', {
        x: Math.round(p.x + v.pageX),
        y: Math.round(p.y + v.pageY),
      })
      .catch(() => undefined)
    // one in another frame does not resolve in ref's: no word on it then
    if (!hit) return
    if (hit.frameId !== found(ref).frame) return 'something of another frame'
    const by = await inWorld<{ tag: string; id: string } | null>(ref, OVER, { node: hit.backendNodeId })
    // the id is the page's own text
    return by ? `${by.tag}${by.id ? ` ${JSON.stringify(cut(by.id, 40))}` : ''}` : undefined
  }
  // Where a click hits the element itself. A bar at the page's edge may cover it: then it goes to the middle.
  const clear = async (ref: string) => {
    let p = await placeOf(ref),
      by = await over(ref, p)
    if (by) {
      await inWorld(ref, MIDDLE)
      p = await placeOf(ref)
      by = await over(ref, p)
    }
    if (by) throw new Error(`${ref} is behind ${by} there: nothing was clicked. Close what covers it, or give x and y`)
    return p
  }

  const done = async (a: ScreenDo, go: (at?: Point) => void) => {
    const at = a.ref === undefined ? undefined : await (a.do === 'click' ? clear : placeOf)(a.ref),
      p = at ? o.picture(at) : a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : undefined
    switch (a.do) {
      case 'click':
        if (!p) throw new Error('click: give ref, or x and y')
        go(p)
        for (const type of ['down', 'up'] as const) o.act({ do: 'pointer', type, ...p })
        return
      case 'type': {
        if (a.text === undefined) throw new Error('type: give text')
        go(p)
        const how = a.ref === undefined ? 'type' : await inWorld<string>(a.ref, FILL, { value: a.text })
        if (how === 'no') throw new Error(`${a.ref} takes no text`)
        if (how === 'none') throw new Error(`${a.ref} has no such value`)
        if (how === 'done') return
        go(p) // the human may have come meanwhile
        if (a.text) o.act({ do: 'text', text: a.text })
        else if (a.ref !== undefined)
          for (const type of ['down', 'up'] as const) o.act({ ...pressOf('Backspace'), type })
        return
      }
      case 'key': {
        if (a.key === undefined) throw new Error('key: give key')
        const press = pressOf(a.key)
        go()
        o.act(press)
        return o.act({ ...press, type: 'up' })
      }
      case 'scroll':
        if (a.dy === undefined && !at) throw new Error('scroll: give dy, ref or both')
        go(p)
        if (a.dy !== undefined) o.act({ do: 'wheel', ...(p ?? o.middle()), dx: 0, dy: a.dy })
    }
  }

  return {
    tree,
    logs: (clean: <T>(v: T) => T) => clean(logs).map(({ kind, text }) => ({ kind, text: cut(text, LOG_MAX) })),
    errors: () => errors,
    // For the human, from the line n on, counted from the tab's first; requests that went well stay out.
    linesFrom: (n: number) => ({
      next: lines,
      lines: logs
        .filter((l) => l.n >= n && l.kind !== 'request')
        .slice(-SHOWN_MAX)
        .map(({ kind, text }) => ({ kind, text: cut(text, LOG_MAX) })),
    }),
    dialog: (type: string, text: string, accepted: boolean) =>
      log('log', `${type} ${quoted(text)}: duckdock ${accepted ? 'accepted' : 'dismissed'} it`),
    // go: called with the place in the picture right before the input; it throws when the human has the screen.
    async act(a: ScreenDo, go: (at?: Point) => void) {
      try {
        await done(a, go)
      } finally {
        void o.call('Runtime.releaseObjectGroup', { objectGroup: 'agent' }).catch(() => {})
      }
    },
    // The page's own events, as they come.
    hear(method: string, params: unknown) {
      switch (method) {
        case 'Runtime.executionContextCreated': {
          const { context: c } = params as { context: { id: number; name: string; auxData?: { frameId?: string } } }
          if (c.name === 'duckdock' && c.auxData?.frameId) worlds.set(c.auxData.frameId, c.id)
          return
        }
        case 'Page.frameDetached':
          return void worlds.delete((params as { frameId: string }).frameId)
        case 'Page.frameNavigated': {
          const { frame: f } = params as { frame: { id: string; url: string } }
          page++
          for (const [ref, x] of refs)
            if (x.frame === f.id || f.id === o.main) (refs.delete(ref), byNode.delete(x.node))
          if (f.id === o.main && f.url !== 'about:blank') log('page', hushed(f.url))
          return
        }
        case 'Runtime.consoleAPICalled': {
          const { type, args, stackTrace } = params as {
            type: string
            args: Remote[]
            stackTrace?: { callFrames: Place[] }
          }
          const kind = type === 'error' || type === 'assert' ? 'error' : type === 'warning' ? 'warning' : 'log'
          return log(kind, args.map(told).join(' ') + from(stackTrace?.callFrames[0]))
        }
        case 'Runtime.exceptionThrown': {
          const { exceptionDetails: d } = params as {
            exceptionDetails: Place & { text: string; exception?: { description?: string } }
          }
          return log('error', d.exception?.description ?? `${d.text}${from(d)}`)
        }
        case 'Log.entryAdded': {
          const { entry: e } = params as { entry: Partial<Place> & { source: string; level: string; text: string } }
          if (e.source !== 'network')
            log(e.level === 'error' ? 'error' : e.level === 'warning' ? 'warning' : 'log', e.text)
          return
        }
        case 'Network.requestWillBeSent': {
          const { requestId, request, type } = params as {
            requestId: string
            request: { url: string; method: string }
            type?: string
          }
          if (!/^https?:/.test(request.url)) return
          asks.set(requestId, { what: `${request.method} ${hushed(request.url)}`, type })
          if (asks.size > ASKS_MAX) asks.delete(asks.keys().next().value!)
          return
        }
        case 'Network.responseReceived': {
          const { requestId, response } = params as { requestId: string; response: { status: number } },
            x = asks.get(requestId)
          if (x && (response.status >= 400 || /^(XHR|Fetch|Document)$/.test(x.type ?? '')))
            log(response.status >= 400 ? 'failed' : 'request', `${response.status} ${x.what}`)
          return
        }
        case 'Network.loadingFinished':
          return void asks.delete((params as { requestId: string }).requestId)
        case 'Network.loadingFailed': {
          const { requestId, errorText, canceled } = params as {
              requestId: string
              errorText: string
              canceled?: boolean
            },
            x = asks.get(requestId)
          asks.delete(requestId)
          if (x && !canceled) log('failed', `${errorText} ${x.what}`)
        }
      }
    },
  }
}
