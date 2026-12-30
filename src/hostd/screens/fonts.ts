// The host's own fonts, for a viewer that draws a page's content: with another machine's fonts its lines break elsewhere.
import { readFile } from 'node:fs/promises'

import { runFile } from '../../node/proc.ts'

export interface Face {
  file: string
  weight: string
  style: 'normal' | 'italic'
}
export interface HostFonts {
  names: Record<string, string> // what a style may ask for, in lower case -> the family that shows
  faces(family: string): Promise<Face[]>
}
// Generic names, and those that Chrome may answer with a font of the same widths.
const GENERIC = ['serif', 'sans-serif', 'monospace', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'cursive', 'fantasy'] // prettier-ignore
const ASKED = [
  ...GENERIC,
  ...['arial', 'helvetica', 'times', 'times new roman', 'courier', 'courier new', 'georgia', 'verdana', 'tahoma'],
  ...['trebuchet ms', 'segoe ui', 'cambria', 'calibri', 'helvetica neue', 'arial narrow', 'palatino', 'garamond'],
]
// fontconfig's weights as CSS has them.
const WEIGHTS = [
  [0, 100],
  [40, 200],
  [50, 300],
  [80, 400],
  [100, 500],
  [180, 600],
  [200, 700],
  [205, 800],
  [210, 900],
] as const
const cssWeight = (w: number) => WEIGHTS.reduce((a, b) => (Math.abs(b[0] - w) < Math.abs(a[0] - w) ? b : a))[1]
const rank = (f: Face) => (f.style === 'italic' ? 2 : 0) + (f.weight === '400' ? 0 : 1) // what most text has goes first
const MAX = 4 << 20 // a font file's bytes

const said = async (argv: string[]) => {
  const r = await runFile(argv, { timeoutMs: 10_000 })
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []
}
// No fontconfig (a Mac): no names, and the viewer's own fonts stay.
type Call = <R = unknown>(method: string, params?: object) => Promise<R>
// What Chrome itself draws a name with, asked on a page of ours: its rules are not fontconfig's.
async function drawn(call: Call) {
  const none = 'duckdock none',
    spans = [none, ...ASKED].map((x) => `<span style='font-family:${GENERIC.includes(x) ? x : `"${x}"`}'>x</span>`)
  await call('Runtime.evaluate', {
    expression: `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`<p id=fonts>${spans.join('')}</p>`)})`,
  })
  await call('DOM.enable')
  await call('CSS.enable')
  const { root } = await call<{ root: { nodeId: number } }>('DOM.getDocument'),
    { nodeIds } = await call<{ nodeIds: number[] }>('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: '#fonts > span',
    })
  const [last, ...all] = await Promise.all(
    nodeIds.map(async (nodeId) => {
      const { fonts } = await call<{ fonts: { familyName: string }[] }>('CSS.getPlatformFontsForNode', { nodeId })
      return fonts[0]?.familyName
    }),
  )
  await call('CSS.disable')
  await call('DOM.disable')
  await call('Runtime.evaluate', { expression: 'document.getElementById("fonts").remove()' })
  // the browser's last resort is its serif: a name that gives it is no font here
  return ASKED.flatMap((x, i) => {
    const f = all[i]
    return f && (f !== last || /^(serif|times.*)$/.test(x)) ? [[x, f] as const] : []
  })
}
let once: Promise<HostFonts> | undefined
export const hostFonts = (call: Call) => (once ??= read(call))
async function read(call: Call): Promise<HostFonts> {
  const names: HostFonts['names'] = {}
  const lines = await said(['fc-list', ':', 'family']).catch(() => [])
  for (const l of lines) for (const f of l.split(',')) names[f.trim().toLowerCase()] = l.split(',')[0]!.trim()
  if (lines.length) for (const [x, f] of await drawn(call).catch(() => [])) names[x] ??= names[f.toLowerCase()] ?? f
  return {
    names,
    async faces(family) {
      const all = await said(['fc-list', `:family=${family}`, '-f', '%{weight}|%{slant}|%{width}|%{file}\n'])
      const seen = new Set<string>()
      const faces = all.flatMap((l) => {
        const [weight = '', slant, width, file = ''] = l.split('|')
        // shortcut: no variable font (its weight is a range) and no collection; add them if a host's default is one
        if (!/^[\d.]+$/.test(weight) || width !== '100' || !/\.(ttf|otf)$/i.test(file)) return []
        const f: Face = { file, weight: String(cssWeight(+weight)), style: slant === '0' ? 'normal' : 'italic' }
        const key = f.weight + f.style
        return seen.has(key) ? [] : (seen.add(key), [f])
      })
      return faces.sort((a, b) => rank(a) - rank(b))
    },
  }
}
export const fontFile = async (f: Face) => {
  const b = await readFile(f.file)
  return b.length <= MAX ? new Uint8Array(b) : undefined
}
