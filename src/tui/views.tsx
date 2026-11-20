import { type MouseEvent } from '@opentui/core'
import { type BoxProps } from '@opentui/react'
import { useEffect, useState, type ReactNode } from 'react'

import { MARK_LOOK, prRole } from '../client/look.ts'
import { key, state, type Mark } from '../client/store.ts'
import { type PullRequest } from '../protocol.ts'
import { spinFrame } from './keys.ts'

import tokensCss from '../app/ui/tokens.css' with { type: 'text' }

// The app's dark theme, read from app/ui/tokens.css's [data-theme="dark"] block: graphite and duck orange. Idle reads
// grey: accent for focus, frames, the selection, the active tab, the duck and a chat that needs the user (look.ts
// MARK_LOOK); accentText for the words in it; err only for errors. Terminals have no alpha: the app's soft tints
// (--selected, --ok-soft, --err-soft) are mixed over --bg.
const dark = new Map(
  [...(tokensCss.match(/:root\[data-theme="dark"\] \{([^}]*)\}/)?.[1] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(
    (m) => [m[1]!, m[2]!.trim()],
  ),
)
const tok = (name: string) => {
  const v = dark.get(name)
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`tokens.css: dark ${name} is not a #rrggbb color`)
  return v
}
const mix = (a: string, p: number, b: string) =>
  // a at p over b
  '#'
  + [1, 3, 5]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
// dim and faint are the TUI's own steps, darker than the app's --fg-muted/--fg-faint; links are the accent.
// Terminal-only, no app counterpart: bright, diffAdd, diffDel.
export const C = {
  text: tok('--fg'),
  dim: '#a1a1aa',
  faint: '#6e6e76',
  accent: tok('--accent'),
  accentText: tok('--accent-text'),
  link: tok('--accent'),
  warn: tok('--warn'),
  err: tok('--err'),
  ok: tok('--ok'),
  shell: tok('--tag-5'),
  plan: tok('--tag-1'),
  // by their token names: look.ts FROM_LOOK's tones (a received message's source)
  'tag-1': tok('--tag-1'),
  'tag-2': tok('--tag-2'),
  'tag-6': tok('--tag-6'),
  bg: tok('--bg'),
  bright: tok('--ansi-15'),
  // GitHub's PR and check colours (look.ts GhRole): glyphs in the plain one, words in ghOn on the -emphasis fill
  'gh-success': tok('--gh-success'),
  'gh-success-emphasis': tok('--gh-success-emphasis'),
  'gh-danger': tok('--gh-danger'),
  'gh-danger-emphasis': tok('--gh-danger-emphasis'),
  'gh-done': tok('--gh-done'),
  'gh-done-emphasis': tok('--gh-done-emphasis'),
  'gh-neutral': tok('--gh-neutral'),
  'gh-neutral-emphasis': tok('--gh-neutral-emphasis'),
  'gh-attention': tok('--gh-attention'),
  'gh-attention-emphasis': tok('--gh-attention-emphasis'),
  ghOn: tok('--gh-on-emphasis'),
  userBg: tok('--surface-3'),
  panel: tok('--surface-2'), // a panel over the screen (/factory's inspector)
  selBg: mix(tok('--fg'), 0.08, tok('--bg')),
  diffAdd: mix(tok('--ok'), 0.12, tok('--bg')),
  diffDel: mix(tok('--err'), 0.12, tok('--bg')),
  // an agent's name in its colour (the app's .agent-glyph): C[`agent-${a}`]
  'agent-claude': tok('--agent-claude'),
  'agent-codex': tok('--agent-codex'),
  'agent-opencode': tok('--agent-opencode'),
  'agent-antigravity': tok('--agent-antigravity'),
}

// " #N " as a chip in its state's GitHub label colours (look.ts prRole; checks running: a dim … after it in the tree);
// its padding is the space around it.
export const prChip = (p: PullRequest) => (
  <span
    fg={C.ghOn}
    bg={C[`${prRole(p)}-emphasis`]}
  >
    {' '}
    #{p.number}{' '}
  </span>
)
export const prsOf = (host: string, project: string) => state.prs.get(key(host, project))

// One 120 ms tick for every spinner (marks, the ripple, the terminal title), running only while one is drawn.
const ticking = new Set<() => void>()
let ticker: ReturnType<typeof setInterval> | undefined
export function onTick(f: () => void) {
  ticking.add(f)
  ticker ??= setInterval(() => ticking.forEach((g) => g()), 120)
  return () => {
    ticking.delete(f)
    if (!ticking.size) (clearInterval(ticker), (ticker = undefined))
  }
}
export const useTick = (on: boolean) => {
  const [, tick] = useState(0)
  useEffect(() => (on ? onTick(() => tick((n) => n + 1)) : undefined), [on])
}

// A chat's mark (store.ts markOf, look.ts MARK_LOOK), or for a workspace the most urgent of its chats'. working and bg
// spin while drawn, each in its role's colour, so an idle chat's background task does not read as a turn. input is a badge " ! ", taking a space on each side from pre and post where they have one.
export const MARK = (m: Mark): [string, string] => [MARK_LOOK[m].glyph, C[MARK_LOOK[m].role]]
export function MarkText({
  m,
  on,
  none = ' ',
  pre = '',
  post = '',
  fg: over,
}: {
  m?: Mark
  on: boolean
  none?: string
  pre?: string
  post?: string
  fg?: string
}) {
  const spin = m === 'working' || m === 'bg'
  useTick(spin)
  const [g, fg] = m ? MARK(m) : [none, C.dim]
  if (m === 'input' && on && !over) {
    const l = pre.endsWith(' ') ? 1 : 0,
      r = post.startsWith(' ') ? 1 : 0
    return (
      <text
        fg={C.dim}
        flexShrink={0}
      >
        {pre.slice(0, pre.length - l)}
        <span
          fg={C.bg}
          bg={fg}
        >
          {' '}
          {g}{' '}
        </span>
        {post.slice(r)}
      </text>
    )
  }
  return (
    <text
      fg={over ?? (on ? fg : C.dim)}
      flexShrink={0}
    >
      {pre}
      {spin ? spinFrame() : g}
      {post}
    </text>
  )
}

// A list row; only rows with an id can be selected. The selection shows as › so it reads without colour.
export interface Row {
  id?: string
  node: (sel: boolean, focused: boolean) => ReactNode
}
export const mark = (sel: boolean) => (sel ? '›' : ' ')
export const bg = (sel: boolean, focused: boolean) => (sel && focused ? C.selBg : undefined)

// Anything clickable: a box that runs click on a press and takes the selection tone while the pointer is over it
// (the terminal's motion tracking, which the renderer turns on); its own background, a keyboard selection's, wins.
export function Click({ click, backgroundColor, children, ...p }: BoxProps & { click: (m: MouseEvent) => void }) {
  const [over, setOver] = useState(false)
  return (
    <box
      flexDirection="row"
      flexShrink={0}
      {...p}
      backgroundColor={backgroundColor ?? (over ? C.selBg : undefined)}
      onMouseDown={click}
      onMouseOver={() => setOver(true)}
      onMouseOut={() => setOver(false)}
    >
      {children}
    </box>
  )
}

// glyph: a coloured mark before left (a check's state), left keeps fg.
export const textRow = (id: string, left: string, right: string, fg = C.text, glyph?: [string, string]): Row => ({
  id,
  node: (sel, f) => (
    <box
      key={id}
      backgroundColor={bg(sel, f)}
      flexDirection="row"
      height={1}
      flexShrink={0}
    >
      <text
        fg={fg}
        flexGrow={1}
        wrapMode="none"
      >
        {mark(sel)} {glyph && <span fg={glyph[1]}>{glyph[0]} </span>}
        {left}
      </text>
      <text
        fg={C.dim}
        flexShrink={0}
        wrapMode="none"
      >
        {' '}
        {right}
      </text>
    </box>
  ),
})
