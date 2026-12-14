import { expect, test } from 'bun:test'

import css from './tokens.css' with { type: 'text' }

// Contrast guard: APCA-W3 0.0.98G Lc of each text-ish token over the grounds it sits on, worst case per scheme.
const block = (head: string) => {
  const body = css.slice(css.indexOf(head) + head.length)
  return body.slice(0, body.indexOf('}'))
}
const vars = (b: string) => {
  const m = new Map([...b.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((x) => [x[1]!, x[2]!.trim()]))
  const get = (k: string): string => {
    const v = m.get(k)
    if (!v) throw new Error(`no ${k}`)
    const ref = v.match(/^var\((--[\w-]+)\)$/)
    return ref ? get(ref[1]!) : v
  }
  return { m, get }
}
const lightBlock = block(':root {'),
  darkBlock = block(':root[data-theme="dark"] {')
const light = vars(lightBlock),
  dark = vars(darkBlock)

const Y = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  const y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4
  return y < 0.022 ? y + (0.022 - y) ** 1.414 : y
}
const signedLc = (txt: string, bg: string) => {
  const t = Y(txt),
    b = Y(bg)
  if (Math.abs(b - t) < 0.0005) return 0
  let o: number
  if (b > t) {
    const s = (b ** 0.56 - t ** 0.57) * 1.14
    o = s < 0.1 ? 0 : s - 0.027
  } else {
    const s = (b ** 0.65 - t ** 0.62) * 1.14
    o = s > -0.1 ? 0 : s + 0.027
  }
  return Math.round(o * 1000) / 10 // to 0.1, as the reference script reports it
}

// --fg-muted is secondary text (APCA 60), not body (75): at 75 dark muted lands next to --fg and the chat loses its hierarchy.
const lc = (txt: string, bg: string) => Math.abs(signedLc(txt, bg))
const MIN: [RegExp, number][] = [
  [/^--fg$/, 90],
  [/^--syntax-/, 60],
  [/^--fg-muted$/, 60],
  [/^--(accent-text|ok|warn|err|mode-plan|mode-shell)$/, 60],
  // Agents keep their official brand colors (the human, 2026-12-04), so they get the non-text floor.
  [/^--agent-[\w-]+$/, 30],
  [/^--fg-faint$/, 30],
  [/^--border-strong$/, 30],
]

// The prefers-color-scheme block is the data-theme="dark" one: the APCA guard below reads one, so both must match.
test('the two dark blocks are identical', () => {
  const media = block(':root:not([data-theme="light"]) {')
  const norm = (b: string) =>
    b
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n')
  expect(norm(media)).toBe(norm(darkBlock))
})

for (const [scheme, t, grounds] of [
  ['light', light, ['--bg', '--surface-1', '--surface-2']],
  ['dark', dark, ['--bg', '--surface-1', '--surface-2']],
] as const) {
  test(`${scheme}: every text token clears its APCA Lc over every ground`, () => {
    const low: string[] = []
    const check = (k: string, min: number, on: readonly string[]) => {
      const worst = on.map((g) => signedLc(t.get(k), t.get(g))).reduce((a, b) => (Math.abs(a) < Math.abs(b) ? a : b))
      if (!(Math.abs(worst) >= min)) low.push(`${k} Lc ${worst.toFixed(1)} < ${min}`)
    }
    check('--fg', 90, ['--row-selected'])
    for (const name of ['--fg-hover', '--fg-muted', '--accent-text']) check(name, 60, ['--row-selected'])
    const keys = [...light.m.keys()] // the light block names every token; dark overrides colors
    for (const [re, min] of MIN) for (const k of keys.filter((k) => re.test(k))) check(k, min, grounds)
    for (const k of keys.filter((k) => k.startsWith('--series-'))) check(k, 30, ['--bg'])
    check('--accent-fg', 60, ['--accent', '--accent-hover', '--accent-active'])
    // A word on --err uses --bg. Dark --err is a light pink, so --accent-fg on it is not a text pair.
    if (lc(t.get('--bg'), t.get('--err')) < 60) low.push('--bg on --err < 60')
    // GitHub's colors: words only on a state's fill; the plain ones are glyphs (the non-text floor)
    for (const [fill, glyph] of [
      ['--gh-open', '--gh-success'],
      ['--gh-closed', '--gh-danger'],
      ['--gh-merged', '--gh-done'],
      ['--gh-draft', '--gh-neutral'],
      ['--gh-pending', '--gh-attention'],
    ] as const) {
      if (lc(t.get('--gh-on-emphasis'), t.get(fill)) < 60) low.push(`--gh-on-emphasis on ${fill} < 60`)
      check(glyph, 30, grounds)
    }
    // Terminal steps are in the dark block only, so the light key list never names them.
    // dim is non-body text (45). faint is a rule: it stays under 30, darker than --fg-faint.
    if (scheme === 'dark') {
      const term = ['--bg', '--surface-1', '--surface-2']
      check('--tui-dim', 45, term)
      check('--tui-faint', 15, term)
    }
    expect(low).toEqual([])
  })
}
