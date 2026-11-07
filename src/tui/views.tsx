import {
  getLinkId,
  MouseButton,
  TargetChannel,
  type MouseEvent,
  type OptimizedBuffer,
  type SyntaxStyle,
} from '@opentui/core'
import { useRenderer, type BoxProps } from '@opentui/react'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'

import type { ChangedFile } from '../client/changes.ts'
import {
  CRITERION_LOOK,
  DISPUTE_GLYPH,
  FACTORY_LOOK,
  hostLook,
  MARK_LOOK,
  prRole,
  syncState,
  TRUST_LOOK,
  turnFoot,
} from '../client/look.ts'
import { prOf, stackOf } from '../client/prs.ts'
import {
  agentNow,
  agentUses,
  agentWho,
  exitCode,
  lastTodos,
  liveLines,
  nowStep,
  omittedOf,
  runEnd,
  stepOf,
  thinkStep,
  TODO_GLYPH,
  todoCount,
  todoIds,
  withWho,
  type StepKind,
} from '../client/steps.ts'
import {
  ago,
  byActivity,
  chatMark,
  checkOf,
  checkTitle,
  fmtDuration,
  fuzzy,
  imgExt,
  isAgentTool,
  isUnread,
  kb,
  key,
  marksOf,
  report,
  setupText,
  state,
  summary,
  wsActive,
  wsLabel,
  type Key,
  type Mark,
} from '../client/store.ts'
import {
  approvalQuestion,
  askChanges,
  askNetwork,
  askWhat,
  changeAt,
  disputeCallOf,
  factoryOf,
  isSendCall,
  lineAskOf,
  lineReplyOf,
  planHead,
  planOf,
  readLines,
  ticketEditOf,
  toolArg,
  toolLabel,
  verdictCallOf,
  type Change,
} from '../client/tools.ts'
import type { HostState } from '../client/types.ts'
import { t, tn, usd } from '../i18n/index.ts'
import {
  VERSION,
  type AskOption,
  type FactoryState,
  type Project,
  type PullRequest,
  type Question,
  type Review,
  type ReviewRound,
  type Session,
  type SessionEvent,
  type SessionStatus,
  type SettingsView,
  type TicketBefore,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import { choiceLine, cut, cutStart, shortVer, SPIN, tabBorder, width as cols, windowStart } from './keys.ts'
import { optionLine } from './lane.ts'
import { endsCustom, mdNode } from './md.ts'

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
  selBg: mix(tok('--fg'), 0.08, tok('--bg')),
  diffAdd: mix(tok('--ok'), 0.12, tok('--bg')),
  diffDel: mix(tok('--err'), 0.12, tok('--bg')),
}

const GLYPH: Record<SessionStatus, string> = {
  working: '●',
  'needs-approval': MARK_LOOK.input.glyph,
  idle: '○',
  error: '✕',
  released: '◌',
}

// " #N " as a chip in its state's GitHub label colours (look.ts prRole; checks running: a dim … after it in the tree);
// its padding is the space around it.
const prChip = (p: PullRequest) => (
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
const useTick = (on: boolean) => {
  const [, tick] = useState(0)
  useEffect(() => (on ? onTick(() => tick((n) => n + 1)) : undefined), [on])
}

// A chat's mark (store.ts markOf, look.ts MARK_LOOK), or for a workspace the most urgent of its chats'. working and bg spin
// while drawn. input is a badge " ! ", taking a space on each side from pre and post where they have one.
const MARK = (m: Mark): [string, string] => [MARK_LOOK[m].glyph, C[MARK_LOOK[m].role]]
function MarkText({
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
      {spin ? SPIN[Math.floor(Date.now() / 120) % SPIN.length] : g}
      {post}
    </text>
  )
}
// Project and host rows: their chats' most urgent mark after the name, and how many are unread.
const marksTail = (h: HostState, ss: HostState['sessions'], sel = false) => {
  const { mark: m, unread } = marksOf(h.name, ss)
  return (
    <>
      {m && m !== 'unread' && (
        <MarkText
          m={m}
          on={h.connected}
          pre=" "
        />
      )}
      {unread ? (
        <text
          fg={sel && h.connected ? C.text : C.dim}
          flexShrink={0}
        >
          {' '}
          ●{unread}
        </text>
      ) : null}
    </>
  )
}
// A host row's hostd version: dim; a warn badge (R restarts it) when it and this client differ, * when only the
// build ids do.
function HostVer({ h }: { h: HostState }) {
  if (!h.version) return null
  const v = shortVer(h.version),
    star = h.outdated && v === shortVer(VERSION) ? '*' : ''
  if (!h.outdated) return <span fg={C.dim}> {v}</span>
  return (
    <>
      {' '}
      <span
        fg={C.bg}
        bg={C.warn}
      >
        {' '}
        {t(h.outdated === 'hostd' ? 'side.hostdOld' : 'side.hostdNewer', { v: v + star })}
        {h.connected && ' R'}{' '}
      </span>
    </>
  )
}

// A list row; only rows with an id can be selected. The selection shows as › so it reads without colour.
export interface Row {
  id?: string
  node: (sel: boolean, focused: boolean) => ReactNode
}
const mark = (sel: boolean) => (sel ? '›' : ' ')
const bg = (sel: boolean, focused: boolean) => (sel && focused ? C.selBg : undefined)

// Workspaces panel: host > project (p:host/id) > workspace (w:host/id). A filter keeps matching workspaces
// and their project.
export function wsRows(q: string): Row[] {
  return state.hosts.flatMap((h) => {
    const on = h.connected
    const projects = h.projects
      .map((p) => ({
        p,
        wss: byActivity(
          h,
          h.workspaces.filter(
            (w) =>
              w.projectId === p.id && (!q || fuzzy(q, `${h.name} ${p.name} ${wsLabel(w)} ${w.name} ${w.branch ?? ''}`)),
          ),
        ),
      }))
      .filter(({ p, wss }) => !q || wss.length || fuzzy(q, `${h.name} ${p.name}`))
    if (q && !projects.length) return []
    const host: Row = {
      node: () => (
        <box
          key={h.name}
          flexDirection="row"
          height={1}
          flexShrink={0}
        >
          <text
            fg={on ? C.text : C.dim}
            wrapMode="none"
            flexShrink={0}
          >
            <b>{h.name}</b>
            <HostVer h={h} />
            {on ? '' : ` (${hostLook(h).down})`}
            {!on && h.error && <span fg={C.err}> · {h.error}</span>}
          </text>
          {marksTail(h, h.sessions)}
        </box>
      ),
    }
    return [
      host,
      ...projects.flatMap(({ p, wss }): Row[] => [
        {
          id: `p:${h.name}/${p.id}`,
          node: (sel, f) => (
            <box
              key={p.id}
              backgroundColor={bg(sel, f)}
              flexDirection="row"
              height={1}
              flexShrink={0}
            >
              <text
                fg={on ? C.text : C.dim}
                wrapMode="none"
                flexShrink={0}
              >
                {mark(sel)} {p.name}
              </text>
              {marksTail(
                h,
                h.sessions.filter((s) => s.workspace.projectId === p.id),
                sel,
              )}
            </box>
          ),
        },
        ...wss.map((w): Row => ({
          id: `w:${h.name}/${w.id}`,
          node: (sel, f) => {
            const ss = h.sessions.filter((s) => s.workspace.id === w.id)
            const { mark: m, unread } = marksOf(h.name, ss)
            const pr = prOf(prsOf(h.name, p.id)?.prs ?? [], w.branch, w.createdAt)
            const label = wsLabel(w),
              at = wsActive(h, w)
            return (
              <box
                key={w.id}
                backgroundColor={bg(sel, f)}
                flexDirection="row"
                height={1}
                flexShrink={0}
              >
                <MarkText
                  m={m}
                  on={on}
                  none={ss.length ? ' ' : '·'}
                  pre={`${mark(sel)} `}
                  post=" "
                />
                <text
                  fg={on && !w.archivedAt ? C.text : C.dim}
                  flexGrow={1}
                  wrapMode="none"
                >
                  {unread ? <b>{label}</b> : label}
                </text>
                {w.archivedAt ? (
                  <text
                    fg={C.dim}
                    flexShrink={0}
                  >
                    {' '}
                    {w.movedTo ? t('move.movedTo', { host: w.movedTo.host }) : t('tui.archived')}
                  </text>
                ) : pr ? (
                  <text
                    fg={C.dim}
                    flexShrink={0}
                  >
                    {on ? prChip(pr) : ` #${pr.number}`}
                    {pr.state === 'open' && pr.checks === 'pending' && <span fg={C.dim}>…</span>}
                  </text>
                ) : null}
                {w.setup?.state === 'failed' ? (
                  <text
                    fg={C.err}
                    flexShrink={0}
                  >
                    {' '}
                    {t('side.setupFailed')} ✕
                  </text>
                ) : null}
                {w.running ? (
                  <text
                    fg={on ? C.ok : C.dim}
                    flexShrink={0}
                  >
                    {' '}
                    ▶{w.running}
                  </text>
                ) : null}
                {unread ? (
                  <text
                    fg={sel && on ? C.text : C.dim}
                    flexShrink={0}
                  >
                    {' '}
                    {unread}
                  </text>
                ) : null}
                {at ? (
                  <text
                    fg={C.dim}
                    flexShrink={0}
                  >
                    {' '}
                    {ago(Date.now() - at)}
                  </text>
                ) : null}
              </box>
            )
          },
        })),
      ]),
    ]
  })
}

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

// The open workspace's chats as tabs in the chat view's top border (keys.ts tabBorder), the chat's info dim at its
// right: ` n m title │`, n the digit alt opens it with. The open one is dark on the accent, which reads on dark and light
// terminals alike (selBg barely shows); the hidden ones are counted, then +. A click picks a tab (a count: the
// nearest hidden one); + starts a new chat. Then the workspace's other tabs (changes, scripts), each with a note in
// its colour (a count, a state).
export interface Extra {
  on: boolean
  label: string
  note?: string
  noteFg?: string
  click: () => void
}
export const extraText = (x: Extra) => ` ${x.label}${x.note ? ` ${x.note}` : ''} `
export function Tabs({
  h,
  keys,
  open,
  width,
  head,
  info,
  focused,
  pick,
  add,
  extra,
}: {
  h: HostState
  keys: Key[]
  open: Key | undefined
  width: number
  head: string
  info: string
  focused: boolean
  pick: (k: Key) => void
  add: () => void
  extra: Extra[] // after the chats' (on: shown instead of the chat)
}) {
  const ss = keys.map((k) => h.sessions.find((s) => key(h.name, s.id) === k)!)
  const ms = ss.map((s) => chatMark(h.name, s))
  const at = keys.indexOf(open ?? '')
  const xw = extra.reduce((n, x) => n + cols(extraText(x)) + 1, 0) // each after a │
  // a checker (store.ts checkOf) follows its chat: ↳ and its title less that chat's
  const name = (s: Session) => {
    const of = checkOf(s)
    return of
      ? `↳ ${checkTitle(
          s,
          h.sessions.find((x) => x.id === of),
        )}`
      : s.title || s.id
  }
  const {
    b,
    info: shown,
    fill,
  } = tabBorder(
    ss.map((s, i) => ({ title: name(s), mark: ms[i] })),
    at,
    head,
    info,
    width - xw,
  )
  const on = h.connected,
    line = focused ? C.accent : C.dim
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
    >
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        ┌─<span fg={focused ? C.accentText : C.text}>{head}</span>
      </text>
      {b.left ? (
        <Click click={() => pick(keys[b.left - 1]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            ‹ {b.left}
            {b.leftMark && <span fg={MARK(b.leftMark)[1]}> {MARK(b.leftMark)[0]}</span>}{' '}
          </text>
        </Click>
      ) : null}
      {b.shown.map(({ i, title }) => {
        const sel = i === at,
          fg = sel ? C.bg : undefined
        return (
          <box
            key={keys[i]}
            flexDirection="row"
            flexShrink={0}
          >
            <Click
              click={() => pick(keys[i]!)}
              backgroundColor={sel ? (on ? C.accent : C.dim) : undefined}
            >
              <text
                fg={fg ?? C.dim}
                flexShrink={0}
                wrapMode="none"
              >
                {' '}
                {i < 9 ? i + 1 : ' '}
              </text>
              <MarkText
                m={ms[i]}
                on={on}
                fg={fg}
                none={ss[i]!.status === 'released' ? '◌' : ' '}
                pre=" "
                post=" "
              />
              <text
                fg={fg ?? (!on ? C.dim : ms[i] === 'input' ? C.warn : C.text)}
                flexShrink={0}
                wrapMode="none"
              >
                {sel || isUnread(keys[i]!) ? <b>{title}</b> : title}{' '}
              </text>
            </Click>
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              │
            </text>
          </box>
        )
      })}
      {b.right ? (
        <Click click={() => pick(keys[keys.length - b.right]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            {b.rightMark && <span fg={MARK(b.rightMark)[1]}>{MARK(b.rightMark)[0]} </span>}
            {b.right} ›{' '}
          </text>
        </Click>
      ) : null}
      <Click click={add}>
        <text
          fg={C.dim}
          wrapMode="none"
        >
          {' '}
          +{' '}
        </text>
      </Click>
      {extra.map((x) => (
        <box
          key={x.label}
          flexDirection="row"
          flexShrink={0}
        >
          <text
            fg={C.dim}
            flexShrink={0}
            wrapMode="none"
          >
            │
          </text>
          <Click
            click={x.click}
            backgroundColor={x.on ? (on ? C.accent : C.dim) : undefined}
          >
            <text
              fg={x.on ? C.bg : C.text}
              flexShrink={0}
              wrapMode="none"
            >
              {' '}
              {x.on ? <b>{x.label}</b> : x.label}
              {x.note && <span fg={x.on ? C.bg : (x.noteFg ?? C.dim)}> {x.note}</span>}{' '}
            </text>
          </Click>
        </box>
      ))}
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        {'─'.repeat(fill)}
        {shown && <span fg={C.dim}> {shown} </span>}─┐
      </text>
    </box>
  )
}

// A changed file's line, width columns: its status (coloured), name, dir (dim, its start cut), +N -M at the right.
const STATUS_FG = { A: C.ok, M: C.warn, D: C.err, R: C.text }
export function FileLine({
  f,
  width: w,
  indent = '',
  dir,
  sel,
}: {
  f: ChangedFile
  width: number
  indent?: string
  dir: boolean
  sel: boolean
}) {
  const stat = `+${f.added} −${f.removed}`,
    room = Math.max(1, w - cols(indent) - 2 - cols(stat) - 1)
  const name = cut(f.name, room),
    left = room - cols(name) - 1
  const d = dir && f.dir && left > 2 ? cutStart(f.dir, left) : ''
  return (
    <text
      height={1}
      flexShrink={0}
      wrapMode="none"
    >
      {indent}
      <span fg={STATUS_FG[f.status]}>{f.status}</span>{' '}
      <span fg={sel ? C.bright : C.text}>
        <b>{name}</b>
      </span>
      {d && <span fg={C.dim}> {d}</span>}
      {' '.repeat(Math.max(0, room - cols(name) - (d ? cols(d) + 1 : 0)))} <span fg={C.ok}>+{f.added}</span>{' '}
      <span fg={C.err}>−{f.removed}</span>
    </text>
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

// A side panel: a bordered list with an "N of M" footer at the bottom border's right, a faint note at its left (this
// client's version) while both fit.
export function Panel({
  title,
  focused,
  height,
  width,
  rows,
  sel,
  pick,
  note = '',
}: {
  title: string
  focused: boolean
  height: number
  width: number
  rows: Row[]
  sel: string | undefined
  pick: (id: string) => void
  note?: string
}) {
  const head = `${focused ? '» ' : ''}${title}`
  const inner = Math.max(1, height - 2)
  const i = rows.findIndex((r) => r.id !== undefined && r.id === sel)
  const ids = rows.filter((r) => r.id !== undefined)
  const start = windowStart(Math.max(i, 0), rows.length, inner)
  const at = ids.findIndex((r) => r.id === sel)
  // The bottom border is drawn here: a box's bottomTitle takes its title's colour, and the counter is dim.
  const line = focused ? C.accent : C.dim,
    n = ids.length ? cut(` ${at + 1}/${ids.length} `, width - 4) : ''
  const fits = (s: string) => !!s && cols(s) + 7 + cols(n) <= width // its spaces and a ─ each side
  const v = fits(note) ? ` ${note} ` : ''
  return (
    <box
      height={height}
      flexShrink={0}
      flexDirection="column"
    >
      <box
        border={['top', 'left', 'right']}
        borderColor={line}
        title={cut(head, width - 4)}
        titleColor={focused ? C.accentText : C.text}
        flexGrow={1}
        flexDirection="column"
      >
        {rows.slice(start, start + inner).map((r) =>
          r.id === undefined ? (
            r.node(false, focused)
          ) : (
            <Click
              key={r.id}
              flexDirection="column"
              click={() => pick(r.id!)}
            >
              {r.node(r.id === sel, focused)}
            </Click>
          ),
        )}
      </box>
      <text
        fg={line}
        height={1}
        flexShrink={0}
        wrapMode="none"
      >
        └
        {v && (
          <>
            ─<span fg={C.faint}>{v}</span>
          </>
        )}
        {'─'.repeat(Math.max(0, width - 3 - cols(n) - (v ? cols(v) + 1 : 0)))}
        <span fg={C.dim}>{n}</span>─┘
      </text>
    </box>
  )
}

// A handoff's other end: that chat on the host of chat `near`, or undefined once it is gone.
export const chatNear = (near: string, id: string) =>
  state.hosts.find((h) => h.sessions.some((s) => s.id === near))?.sessions.find((s) => s.id === id)

// A transcript entry: an event, or a tool call with its result and (an Agent's) subagent steps. size counts the
// events in it, so a memo'd entry redraws only when one joined it; the tree is rebuilt per events change.
// of: on a background Agent's second result (its end, after the placeholder), the call; it is an entry of its own.
// end: a shell's shell_end. ms: on a turn_end, the turn's duration since its turn_start.
// step: an Agent call's latest progress event. ans: a plan's answer (its block folds; no ⎿ line of its own); qa: a
// question's answers, shown under each question. fold: a todos event before the last one (steps.ts lastTodos).
// reply: a factory_ask's answer, the line's next message to the builder (lineReplyOf), shown on its card.
// from: a relay's message (its words, its sender).
export interface Node {
  from?: Extract<SessionEvent, { type: 'message' }>
  fold?: boolean
  ans?: Extract<SessionEvent, { type: 'approval_resolved' }>
  qa?: Extract<SessionEvent, { type: 'answered' }>
  reply?: ReturnType<typeof lineReplyOf>
  e: SessionEvent
  res?: Extract<SessionEvent, { type: 'tool_result' }>
  end?: Extract<SessionEvent, { type: 'shell_end' }>
  kids: Node[]
  size: number
  up?: Node
  of?: Node
  ms?: number
  step?: Extract<SessionEvent, { type: 'progress' }>
}
export function tree(es: SessionEvent[]): Node[] {
  const top: Node[] = [],
    calls = new Map<string, Node>(),
    shells = new Map<string, Node>(),
    plans = new Map<string, Node>(),
    asked = new Map<string, Node>()
  const msgs = new Map<string, Extract<SessionEvent, { type: 'message' }>>()
  const bump = (n?: Node) => {
    for (; n; n = n.up) n.size++
  }
  const todo = todoIds(es),
    live = lastTodos(es),
    card = es.findLast((e) => e.type === 'review') // a chat's review: its latest card alone
  let start: number | undefined, line: Node | undefined // line: the latest factory_ask, till its answer came
  for (const e of es) {
    if (e.type === 'review' && e !== card) continue
    if (e.type === 'turn_start') start = e.ts
    const reply = line && e.type === 'user' ? lineReplyOf(e.text) : undefined
    if (reply) {
      ;((line!.reply = reply), bump(line), (line = undefined))
      continue
    }
    if ((e.type === 'tool_call' || e.type === 'tool_result') && todo.has(e.id)) continue
    if (e.type === 'shell_end') {
      const sh = shells.get(e.id)
      if (sh) ((sh.end = e), sh.size++)
      continue
    }
    if (e.type === 'approval_resolved' && plans.has(e.id)) {
      const p = plans.get(e.id)!
      ;((p.ans = e), bump(p))
      continue
    }
    if (e.type === 'answered' && asked.has(e.id)) {
      const q = asked.get(e.id)!
      ;((q.qa = e), bump(q))
      continue
    }
    if (e.type === 'progress') {
      const c = calls.get(e.parent)
      if (c) ((c.step = e), bump(c))
      continue
    }
    const c = e.type === 'tool_result' ? calls.get(e.id) : undefined
    const end = c?.res && c.e.type === 'tool_call' && isAgentTool(c.e.name)
    if (c && !end) {
      ;((c.res = e as Node['res']), bump(c))
      if (!c.res!.isError && c.e.type === 'tool_call' && lineAskOf(c.e.name, c.e.input)) line = c // a refused ask (one open already) asks nothing
      continue
    }
    const up = 'parent' in e && e.parent ? calls.get(e.parent) : undefined
    if (e.type === 'message') msgs.set(e.id, e)
    const from = e.type === 'user' && e.relay ? msgs.get(e.relay) : undefined
    const n: Node = {
      e,
      kids: [],
      size: 1,
      up,
      ...(from && { from }),
      ...(end && { of: c }),
      ...(e.type === 'turn_end' && start !== undefined && { ms: e.ts - start }),
      ...(e.type === 'todos' && e !== live && { fold: true }),
    }
    if (e.type === 'tool_call') calls.set(e.id, n)
    if (e.type === 'shell') shells.set(e.id, n)
    if (e.type === 'approval_request' && planOf(e) !== undefined) plans.set(e.id, n)
    if (e.type === 'question') asked.set(e.id, n)
    ;(up ? up.kids : top).push(n)
    bump(up)
  }
  return top
}
// The lane cards shown before top node j (j = nodes.length: after the last), by time: a card between a turn's
// opening message and its turn_start goes after the message, as the message is a node of its own.
export const cardsBefore = <T extends { ts: number }>(cards: T[], nodes: Node[], j: number) =>
  cards.filter((c) => (j === nodes.length || c.ts < nodes[j]!.e.ts) && (!j || c.ts >= nodes[j - 1]!.e.ts))
// A plain left click on a link (OpenTUI's markdown marks bare URLs and [label](url)) hands go its whole URL, even
// wrapped or cut: the press notes the cell and its link, any drag (it selects) forgets them, and the release on
// that cell opens the link only if it is still the one pressed. The link under the pointer is drawn bright.
const BRIGHTEN = new Float32Array([0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1]) // halfway to white
export function useLinkClick(go: (url: string) => void) {
  const r = useRenderer()
  const press = useRef<{ x: number; y: number; url: string } | null>(null)
  // The pointer's cell; its link is read off the frame being drawn, so text moving under a still pointer counts.
  // ponytail: a render per pointer move over the transcript.
  const over = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const draw = (buf: OptimizedBuffer) => {
      const p = over.current
      if (!p) return
      const at = buf.buffers.attributes,
        id = getLinkId(at[p.y * buf.width + p.x] ?? 0),
        m: number[] = []
      if (!id) return
      for (let i = 0; i < at.length; i++)
        if (getLinkId(at[i]!) === id) m.push(i % buf.width, Math.floor(i / buf.width), 1)
      buf.colorMatrix(BRIGHTEN, new Float32Array(m), 1, TargetChannel.FG)
    }
    r.addPostProcessFn(draw)
    return () => r.removePostProcessFn(draw)
  }, [])
  const hover = (m: MouseEvent | null) => ((over.current = m && { x: m.x, y: m.y }), r.requestRender())
  return {
    onMouseMove: hover,
    onMouseOver: hover, // also after a render puts another renderable under the pointer
    onMouseOut: () => hover(null),
    onMouseDown: (m: MouseEvent) => {
      const url = m.button === MouseButton.LEFT && r.getLinkAt(m.x, m.y)
      press.current = url ? { x: m.x, y: m.y, url } : null
    },
    onMouseDrag: () => void (press.current = null),
    onMouseUp: (m: MouseEvent) => {
      const p = press.current
      press.current = null
      if (p && p.x === m.x && p.y === m.y && r.getLinkAt(m.x, m.y) === p.url) go(p.url)
    },
  }
}
const MD = mdNode(C)
// A last block of mdNode's leaves a blank row below; the negative margin takes it back.
const Md = ({ text, syntax }: { text: string; syntax: SyntaxStyle }) => (
  <markdown
    content={text}
    syntaxStyle={syntax}
    fg={C.text}
    renderNode={MD}
    marginBottom={endsCustom(text) ? -1 : 0}
  />
)
const Gutter = ({ g, fg, top = 0, children }: { g: string; fg: string; top?: number; children: ReactNode }) => (
  <box
    flexDirection="row"
    flexShrink={0}
    marginTop={top}
  >
    <text
      fg={fg}
      width={g.length}
      flexShrink={0}
    >
      {g}
    </text>
    <box
      flexGrow={1}
      flexShrink={1}
    >
      {children}
    </box>
  </box>
)

// An edit's or write's summary line, then its lines (numbered when known, -/+ on red/green): the first DIFF, all when open.
const DIFF = 10
function Diff({ ch, open }: { ch: Change; open: boolean }): React.ReactNode {
  // each file under its own header; one cut short, the whole change's totals first (only they are known)
  if (ch.files)
    return (
      <box
        flexDirection="column"
        flexShrink={0}
      >
        {ch.capped && (
          <text fg={C.dim}>
            {t('tool.updated', { path: ch.path, adds: tn('tool.adds', ch.add), dels: tn('tool.dels', ch.del) })} ·{' '}
            {t('tool.capped')}
          </text>
        )}
        {ch.files.map((f, i) => (
          <Diff
            key={i}
            ch={f}
            open={open}
          />
        ))}
      </box>
    )
  const ls = open ? ch.lines : ch.lines.slice(0, DIFF)
  const w = String(Math.max(0, ...ls.map((l) => l.n))).length
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      <text fg={C.dim}>
        {ch.part
          ? changeAt(ch)
          : ch.write
            ? tn('tool.wrote', ch.lines.length, { path: changeAt(ch) })
            : t('tool.updated', { path: changeAt(ch), adds: tn('tool.adds', ch.add), dels: tn('tool.dels', ch.del) })}
      </text>
      {ls.map((l, i) => (
        <text
          key={i}
          fg={C.text}
          bg={l.k === '+' ? C.diffAdd : l.k === '-' ? C.diffDel : undefined}
          wrapMode="none"
          flexShrink={0}
        >
          <span fg={C.dim}>{l.n ? String(l.n).padStart(w) : ' '.repeat(w)}</span>{' '}
          {l.k === ' ' ? ' ' : <span fg={l.k === '+' ? C.ok : C.dim}>{l.k}</span>} {l.s}
        </text>
      ))}
      {ls.length < ch.lines.length ? (
        <text fg={C.dim}>… {tn('count.lines', ch.lines.length - ls.length)}</text>
      ) : (
        ch.capped && <text fg={C.dim}>… {t('tool.capped')}</text>
      )}
    </box>
  )
}

// What a pending approval would do, in full (tools.ts askChanges, askWhat): its file changes as diffs, a command with
// all its lines, else the input; then cwd, the agent's reason and a wider grant. hidden: characters the adapter cut for
// transport, which allowing grants too.
function Asked({
  tool,
  input,
  hidden,
  before,
}: {
  tool: string
  input: unknown
  hidden?: number
  before?: TicketBefore
}) {
  const o = (input ?? {}) as Record<string, unknown>,
    ed = ticketEditOf({ tool, input, before })
  if (ed)
    return (
      // a ticket_edit: its title before and after, its description's diff
      <box
        flexDirection="column"
        flexShrink={0}
      >
        {ed.title !== undefined && <text fg={C.text}>{t('ap.ticketTitle', { was: ed.was, now: ed.title })}</text>}
        {ed.body && (
          <Diff
            ch={ed.body}
            open
          />
        )}
        {ed.folded > 0 && <text fg={C.dim}>{tn('ap.ticketFolded', ed.folded)}</text>}
        {ed.title === undefined && !ed.body && <text fg={C.warn}>{t('ap.ticketSame', { key: ed.key })}</text>}
      </box>
    )
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const ch = askChanges(tool, input),
    net = askNetwork(input)
  const note = (s: string | false | undefined) => (s ? <text fg={C.dim}>{s}</text> : null)
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      {ch.length ? (
        ch.map((x, i) => (
          <box
            key={i}
            flexDirection="column"
            flexShrink={0}
          >
            <Diff
              ch={x}
              open
            />
            {!x.lines.length && <text fg={C.warn}>{t('ap.noDiff')}</text>}
          </box>
        ))
      ) : (
        <text
          fg={C.text}
          wrapMode="char"
        >
          {askWhat(input)}
        </text>
      )}
      {note(!ch.length && str(o.cwd) && t('ap.cwd', { dir: str(o.cwd)! }))}
      {note(str(o.reason))}
      {note(str(o.grantRoot) && t('ap.grantRoot', { dir: str(o.grantRoot)! }))}
      {note(net && t('ap.network', { url: net }))}
      {!!hidden && <text fg={C.warn}>{tn('ap.hidden', hidden)}</text>}
    </box>
  )
}

// A question's header as a chip before its text (none without one).
export const QChip = ({ q, dim }: { q: Question; dim?: boolean }) =>
  q.header ? (
    <>
      <span
        fg={dim ? C.dim : C.accentText}
        bg={C.userBg}
      >{` ${q.header} `}</span>{' '}
    </>
  ) : null
const SHELL = 20 // a shell's output lines shown while not open
const LIVE = 5 // a running command's last output lines shown under its row
// A running command's spinner and age, at its row's right (hostd's clock may be ahead: never later than now).
function RunAge({ from }: { from: number }) {
  useTick(true)
  const now = Date.now()
  return (
    <text
      fg={C.dim}
      wrapMode="none"
      flexShrink={0}
    >
      {' '}
      {SPIN[Math.floor(now / 120) % SPIN.length]} {fmtDuration(now - Math.min(now, from))}
    </text>
  )
}
const RunEndText = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
  ms === undefined ? null : (
    <text
      fg={ok ? C.ok : C.err}
      wrapMode="none"
      flexShrink={0}
    >
      {' '}
      {runEnd(ms, ok, code)}
    </text>
  )
// A running command's output so far (store.ts outputOf): its last lines.
const Live = ({ tail }: { tail?: string }) =>
  tail ? (
    <Gutter
      g="  ⎿  "
      fg={C.dim}
    >
      <text fg={C.dim}>{liveLines(tail, LIVE).join('\n')}</text>
    </Gutter>
  ) : null
// A collapsed output in one row: its first line, clipped by the row, then how many lines follow.
function FirstLine({ out, fg }: { out: string; fg: string }) {
  const ls = out.split('\n')
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
    >
      <text
        fg={fg}
        wrapMode="none"
        flexShrink={1}
      >
        {ls[0] || t('panel.noOutput')}
      </text>
      {ls.length > 1 && (
        <text
          fg={fg}
          wrapMode="none"
          flexShrink={0}
        >
          {' '}
          ({tn('count.lines', ls.length - 1)})
        </text>
      )}
    </box>
  )
}
// A task's glyph and text colours: done dim, the active one bright.
export const TODO_FG = { done: [C.ok, C.faint], active: [C.accent, C.bright], pending: [C.faint, C.dim] } as const
const KIND: Record<StepKind, string> = {
  think: '✻',
  shell: '$',
  read: '≡',
  edit: '✎',
  search: '⌕',
  web: '◍',
  skill: '✦',
  agent: '◆',
  mcp: '⊞',
  todo: '☐',
  tool: '•',
}
// Claude Code's look: ● text as markdown, ● Tool(arg) with ⎿ its result, a blank row between entries. open: results
// in full and subagent steps nested, else first lines and a count.
// The one block of a fact that asks the human or tells of an agent's act, in the chat and in /factory alike, as the app's
// AskCard (DD-55): an approval, a question, a dispute, a document or decision to accept. A rule at its left, its head
// bold, in tone (default the accent) while it waits for the human (live), dim once closed or when it only reports.
export function AskBlock({
  head,
  aside,
  live,
  tone,
  children,
}: {
  head: ReactNode
  aside?: ReactNode
  live?: boolean
  tone?: 'accent' | 'warn'
  children?: ReactNode
}) {
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
      border={['left']}
      borderColor={live ? C[tone ?? 'accent'] : C.dim}
      paddingLeft={1}
    >
      <text fg={live ? (tone === 'warn' ? C.warn : C.accentText) : C.dim}>
        <b>{head}</b>
        {aside}
      </text>
      {children}
    </box>
  )
}
// A pending approval, in the chat's transcript and wherever else it is answered: its question (tools.ts), then what
// it would do in full.
export const Approval = ({ e }: { e: Extract<SessionEvent, { type: 'approval_request' }> }) => (
  <AskBlock
    head={`${MARK_LOOK.input.glyph} ${approvalQuestion(e.tool)}`}
    live
  >
    <Asked
      tool={e.tool}
      input={e.input}
      hidden={e.hidden}
      before={e.before}
    />
  </AskBlock>
)
// A factory line builder's question (factory_ask), in its chat and in /factory alike, as the agent's questions' block:
// whom it asks, its text (the agent's: untrusted), then the answer sent or come (an agent's: untrusted). live: still
// open; prompt: the human's, answered from the prompt. options: the builder's choices, numbered (askAnswer).
export function LineQuestion({
  to,
  question,
  options,
  unanswered,
  product,
  live,
  prompt,
  sent,
  reply,
}: {
  to: string
  question: string
  options?: AskOption[]
  unanswered?: string
  product?: boolean
  live?: boolean
  prompt?: boolean
  sent?: boolean
  reply?: { by: string; text: string; product?: true }
}) {
  const who = product ? t('factory.theProduct') : to === 'human' ? t('factory.human') : to
  return (
    <AskBlock
      live={live}
      head={`? ${t(prompt ? 'factory.asksTo' : 'factory.asked', { to: who })}`}
      aside={
        <>
          {unanswered && <span fg={C.dim}>{`  ${t('factory.unanswered', { role: unanswered })}`}</span>}
          {prompt && <span fg={C.dim}>{`  ${t('q.below')}`}</span>}
        </>
      }
    >
      <text fg={C.warn}>{t('factory.question')}</text>
      <text fg={live ? C.text : C.dim}>{question}</text>
      {options?.map((o, k) => (
        <text
          key={k}
          fg={live ? C.text : C.dim}
        >
          {optionLine(o, k)}
        </text>
      ))}
      {sent && (
        <text fg={C.dim}>
          {'  ⎿  '}
          {t('factory.answerSent')}
        </text>
      )}
      {reply && reply.by !== 'human' && (
        <text fg={C.warn}>
          {t('factory.answerOf', { by: reply.product ? `${reply.by} (${t('factory.theProduct')})` : reply.by })}
        </text>
      )}
      {reply && (
        <text fg={C.dim}>
          {'  ⎿  '}
          <span fg={C.bright}>{reply.text}</span>
        </text>
      )}
    </AskBlock>
  )
}
// The human's typed answer to a factory_ask: a bare 1–N is that option's label, else the text as typed.
export const askAnswer = (text: string, options?: AskOption[]) =>
  (/^\d+$/.test(text.trim()) && options?.[+text.trim() - 1]?.label) || text.trim()
// A factory item's state as its pip (look.ts FACTORY_LOOK, as the app's badge): its glyph and colour.
export const statePip = (s: FactoryState): [string, string] => [FACTORY_LOOK[s].glyph, C[FACTORY_LOOK[s].role]]
// An inspection's verdict, in the inspector's chat (its factory_verdict) and in /factory alike, as the app's: its score
// and inspector, each criterion (its text when known) with its evidence dim under it, then the notes (agents' text).
export function Verdict({
  criteria,
  notes,
  by,
}: {
  criteria: { id: string; text?: string; pass: boolean; evidence: string }[]
  notes: string
  by?: string
}) {
  const k = criteria.filter((c) => c.pass).length,
    m = CRITERION_LOOK[k === criteria.length ? 'pass' : 'fail']
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
    >
      <text
        fg={C.text}
        wrapMode="none"
      >
        <span fg={C[m.role]}>{m.glyph}</span> <b>{t('factory.verdict', { k, n: criteria.length })}</b>
        {by && <span fg={C.dim}>{`  ${t('factory.inspectedBy', { who: by })}`}</span>}
      </text>
      {criteria.map((c) => {
        const x = CRITERION_LOOK[c.pass ? 'pass' : 'fail']
        return (
          <box
            key={c.id}
            flexDirection="column"
            flexShrink={0}
            paddingLeft={2}
          >
            <text fg={C.text}>
              <span fg={C[x.role]}>{x.glyph}</span> {c.text ?? c.id}
            </text>
            {c.evidence && (
              <box
                paddingLeft={2}
                flexShrink={0}
              >
                <text fg={C.dim}>{c.evidence}</text>
              </box>
            )}
          </box>
        )
      })}
      {notes.trim() && (
        <box
          paddingLeft={2}
          flexShrink={0}
        >
          <text fg={C.dim}>{notes}</text>
        </box>
      )}
    </box>
  )
}
// A builder's dispute of a criterion, in its chat (its factory_dispute) and in /factory alike, as the app's card: which
// (its text when known), the builder's why and the inspector's evidence (agents' text, untrusted). live: it waits for the
// human.
export function Dispute({
  criterion,
  text,
  why,
  evidence,
  live,
}: {
  criterion: string
  text?: string
  why: string
  evidence?: string
  live?: boolean
}) {
  return (
    <AskBlock
      live={live}
      tone="warn"
      head={`${DISPUTE_GLYPH} ${text === undefined ? t('factory.disputes', { id: criterion }) : t('factory.dispute', { id: criterion, text })}`}
    >
      <text fg={C.warn}>{t('factory.why')}</text>
      <text fg={live ? C.text : C.dim}>{why}</text>
      {evidence !== undefined && (
        <>
          <text fg={C.warn}>{t('factory.evidence')}</text>
          <text fg={C.dim}>{evidence}</text>
        </>
      )}
    </AskBlock>
  )
}
// width: the transcript's, for the one-line tool headers. A step is one row until open: its kind, title, preview and,
// at the right, an edit's +/- or a failure's line; a click on it (toggle) opens that one alone.
// live: a running shell's or call's output so far. ask: the chat's open factory_ask (Session.asking), on its call.
export const Entry = memo(
  function Entry({
    n,
    pending,
    open,
    syntax,
    width,
    toggle,
    live,
    ask,
  }: {
    n: Node
    pending: boolean
    open: boolean
    syntax: SyntaxStyle
    width: number
    toggle?: (seq: number) => void
    live?: string
    ask?: Session['asking']
  }): ReactNode {
    const e = n.e
    const line = e.type === 'tool_call' && !n.res?.isError ? lineAskOf(e.name, e.input) : undefined
    if (line) {
      const o = n.reply ? undefined : ask,
        human = o?.to === 'human' && !o.product
      // answered by the product: it was the human's question (the product answers no other), the product on the answer
      return (
        <LineQuestion
          to={o?.to ?? (n.reply ? (n.reply.product ? 'human' : n.reply.by) : line.to)}
          question={line.question}
          options={line.options}
          unanswered={o?.unanswered}
          product={o?.product}
          live={!!o && !o.answered}
          prompt={human && !o.answered}
          sent={human && !!o.answered}
          reply={n.reply}
        />
      )
    }
    const verdict = e.type === 'tool_call' && !n.res?.isError ? verdictCallOf(e.name, e.input) : undefined
    if (verdict)
      return (
        <Verdict
          criteria={verdict.criteria}
          notes={verdict.notes}
        />
      )
    const dispute = e.type === 'tool_call' && !n.res?.isError ? disputeCallOf(e.name, e.input) : undefined
    if (dispute)
      return (
        <Dispute
          criterion={dispute.criterion}
          why={dispute.why}
        />
      )
    if (e.type === 'tool_call' && isSendCall(e.name) && n.res && !n.res.isError) return null // its message_sent shows it
    switch (e.type) {
      case 'user':
        if (n.from)
          return (
            <box
              flexDirection="column"
              marginTop={1}
              flexShrink={0}
            >
              <text fg={C.accentText}>
                ✉ {t(e.text.startsWith('The human delivered this task') ? 'msg.taskFrom' : 'msg.fromChat')}{' '}
                {n.from.fromTitle} · {n.from.workspace} · {t('msg.delivered')}
              </text>
              <Gutter
                g="  ⎿  "
                fg={C.dim}
              >
                <text fg={C.text}>{n.from.text}</text>
              </Gutter>
            </box>
          )
        if (e.relay)
          return (
            <text
              fg={C.dim}
              marginTop={1}
            >
              ✉ {t('msg.relayed')}
            </text>
          ) // a delivered message whose message event is not loaded
        const f = factoryOf(e.text)
        if (f)
          return (
            <box
              flexDirection="column"
              marginTop={1}
              flexShrink={0}
            >
              <text fg={f.bad ? C.err : C.accentText}>◆ {t('msg.factory')}</text>
              <Gutter
                g="  ⎿  "
                fg={f.bad ? C.err : C.dim}
              >
                <text fg={C.text}>{f.text}</text>
              </Gutter>
            </box>
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <box
              backgroundColor={C.userBg}
              flexShrink={0}
            >
              <text fg={C.bright}>❯ {e.text}</text>
            </box>
            {e.images?.map((x) => (
              <text
                key={x.id}
                fg={C.dim}
              >
                {'  '}
                {t('attach.sent', { ext: imgExt(x.mime), size: kb(x.bytes) })}
              </text>
            ))}
          </box>
        )
      case 'assistant_text':
        return (
          <Gutter
            g="● "
            fg={C.text}
            top={1}
          >
            <Md
              text={e.text}
              syntax={syntax}
            />
          </Gutter>
        )
      case 'thinking': {
        const first = thinkStep(e.text).preview
        return (
          <Click
            flexDirection="column"
            marginTop={1}
            click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}
          >
            <text
              fg={C.dim}
              wrapMode="none"
            >
              <span fg={C.dim}>{KIND.think}</span> <b>{t('step.thinking')}</b>
              {!open && cut(`  ${first}`, width - 3 - t('step.thinking').length)}
            </text>
            {open && (
              <Gutter
                g="  ⎿  "
                fg={C.dim}
              >
                <text fg={C.dim}>{e.text.trim()}</text>
              </Gutter>
            )}
          </Click>
        )
      }
      case 'tool_call': {
        const r = n.res,
          arg = toolArg(e.name, e.input)
        const agent = n.kids.length > 0 || isAgentTool(e.name),
          calls = n.kids.flatMap((k) => (k.e.type === 'tool_call' ? [k.e] : []))
        const now = agentNow(n.step, calls.at(-1)),
          uses = agentUses(calls.length, n.step)
        const shell = !agent && stepOf(e).kind === 'shell'
        if (!open && !agent) {
          const s = stepOf(e, r, e.ts),
            ch = s.change
          const end = shell && r && s.ms !== undefined ? ` ${runEnd(s.ms, !s.isError, exitCode(r.output))}` : ''
          const right =
            end
            || (s.error
              ? ` ${s.error}`
              : ch
                ? ` +${ch.add} −${ch.del}`
                : e.name === 'Read' && r
                  ? ` ${tn('tool.read', readLines(r.output))}`
                  : shell && !r
                    ? ' ⠋ 0:00:00'
                    : '')
          const rw = Math.min(right.length, Math.floor(width / 3)),
            title = cut(s.title, width - 2 - rw)
          return (
            <box
              flexDirection="column"
              marginTop={1}
              flexShrink={0}
            >
              <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}>
                <text
                  fg={s.isError ? C.err : C.text}
                  wrapMode="none"
                  flexShrink={0}
                >
                  <span fg={!r ? C.dim : s.isError ? C.err : C.ok}>{KIND[s.kind]}</span> <b>{title}</b>
                </text>
                <text
                  fg={C.dim}
                  wrapMode="none"
                  flexGrow={1}
                  flexShrink={1}
                >
                  {cut(`  ${s.preview}`, Math.max(0, width - 2 - title.length - rw))}
                </text>
                {shell && !r ? (
                  <RunAge from={e.ts} />
                ) : (
                  right && (
                    <text
                      fg={s.isError ? C.err : end ? C.ok : C.dim}
                      wrapMode="none"
                      flexShrink={0}
                    >
                      {ch ? (
                        <>
                          {' '}
                          <span fg={C.ok}>+{ch.add}</span> <span fg={C.dim}>−{ch.del}</span>
                        </>
                      ) : (
                        cut(right, rw)
                      )}
                    </text>
                  )
                )}
              </Click>
              {!r && <Live tail={live} />}
            </box>
          )
        }
        const out = r ? report(r.output).trimEnd() : ''
        const ch = r && !agent ? stepOf(e, r).change : null
        const read = e.name === 'Read' && r && !r.isError
        const name = ch && !ch.write ? 'Update' : toolLabel(e.name),
          what = ch ? stepOf(e, r).preview || changeAt(ch) : arg,
          who = agent ? agentWho(e.input) : undefined,
          room = width - 2 - name.length
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}>
              <text
                fg={C.text}
                wrapMode="none"
                flexGrow={1}
                flexShrink={1}
              >
                <span fg={!r ? C.dim : r.isError ? C.err : C.ok}>●</span> <b>{cut(name, width - 2)}</b>
                {who ? (
                  <>
                    {cut('(', room)}
                    <span fg={C.text}>{cut(who, room - 1)}</span>
                    {cut(` · ${what})`, room - 1 - who.length)}
                  </>
                ) : (
                  cut(what ? `(${what})` : '', room)
                )}
              </text>
              {shell
                && (r ? (
                  <RunEndText
                    ms={r.ts - e.ts}
                    ok={!r.isError}
                    code={exitCode(r.output)}
                  />
                ) : (
                  <RunAge from={e.ts} />
                ))}
            </Click>
            {!r && <Live tail={live} />}
            {agent
              && (open ? (
                <box
                  flexDirection="column"
                  paddingLeft={2}
                  flexShrink={0}
                >
                  {n.kids.map((k) => (
                    <Entry
                      key={k.e.seq}
                      n={k}
                      pending={false}
                      open
                      syntax={syntax}
                      width={width - 2}
                    />
                  ))}
                </box>
              ) : (
                <text
                  fg={C.dim}
                  wrapMode="none"
                >
                  {cut(
                    `  ⎿  ${tn('count.toolUses', uses)} · ${t(!r ? 'ev.running' : r.isError ? 'ev.failed' : 'ev.done')}${!r && now ? ` · ${now}` : ''}`,
                    width,
                  )}
                </text>
              ))}
            {r && (
              <Gutter
                g="  ⎿  "
                fg={r.isError ? C.err : C.dim}
                top={open && n.kids.length ? 1 : 0}
              >
                {ch ? (
                  <Diff
                    ch={ch}
                    open={open}
                  />
                ) : open && agent && !r.isError ? (
                  <Md
                    text={out}
                    syntax={syntax}
                  />
                ) : open || read ? (
                  <text fg={r.isError ? C.err : C.dim}>
                    {open ? out || t('panel.noOutput') : tn('tool.read', readLines(out))}
                  </text>
                ) : (
                  <FirstLine
                    out={out}
                    fg={r.isError ? C.err : C.dim}
                  />
                )}
              </Gutter>
            )}
          </box>
        )
      }
      case 'tool_result': {
        // a background agent's end, else one whose call is not in the log
        const call = n.of?.e
        if (call?.type !== 'tool_call')
          return (
            <Gutter
              g="  ⎿  "
              fg={e.isError ? C.err : C.dim}
            >
              <FirstLine
                out={report(e.output)}
                fg={e.isError ? C.err : C.dim}
              />
            </Gutter>
          )
        const out = report(e.output).trim(),
          done = t(e.isError ? 'ev.failed' : 'ev.done'),
          lead = withWho(agentWho(call.input), '')
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text
              fg={C.text}
              wrapMode="none"
            >
              <span fg={e.isError ? C.err : C.ok}>●</span> {call.name}{' '}
              <b fg={C.text}>
                {lead}"{cut(summary(call.input), width - 6 - call.name.length - done.length - lead.length)}"
              </b>{' '}
              {done}
            </text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              {open ? (
                <Md
                  text={out}
                  syntax={syntax}
                />
              ) : (
                <FirstLine
                  out={out}
                  fg={C.dim}
                />
              )}
            </Gutter>
          </box>
        )
      }
      case 'shell': {
        // ! command, then its output (dim, the first SHELL lines unless open) and a failed exit
        const end = n.end,
          lines = end?.output.trimEnd().split('\n') ?? [],
          shown = open ? lines : lines.slice(0, SHELL)
        const bad = !!end && end.exitCode !== 0
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <box
              flexDirection="row"
              height={1}
              flexShrink={0}
            >
              <text
                fg={C.text}
                wrapMode="none"
                flexGrow={1}
                flexShrink={1}
              >
                <span fg={!end ? C.dim : bad ? C.err : C.ok}>!</span>{' '}
                <b>{cut(e.command.split('\n')[0]!, width - 14)}</b>
              </text>
              {end ? (
                <RunEndText
                  ms={end.ts - e.ts}
                  ok={!bad}
                  code={end.exitCode}
                />
              ) : (
                <RunAge from={e.ts} />
              )}
            </box>
            {!end ? (
              <Live tail={live} />
            ) : (
              <Gutter
                g="  ⎿  "
                fg={bad ? C.err : C.dim}
              >
                <text
                  fg={C.dim}
                >{`${end.cut ? `… ${t('shell.cut')}\n` : ''}${shown.join('\n') || t('panel.noOutput')}${shown.length < lines.length ? `\n… ${tn('count.lines', lines.length - shown.length)}` : ''}`}</text>
              </Gutter>
            )}
          </box>
        )
      }
      case 'shell_end':
        return null
      case 'approval_request': {
        const plan = planOf(e)
        if (plan !== undefined) {
          // a block with an accent rule; answered, its head alone (▸) until opened
          const d = n.ans?.decision,
            shut = !!d && !open
          return (
            <box
              flexDirection="column"
              marginTop={1}
              flexShrink={0}
            >
              <Click click={(m) => m.button === MouseButton.LEFT && !!d && toggle?.(e.seq)}>
                <text
                  fg={!d ? C.accentText : C.dim}
                  wrapMode="none"
                >
                  <b>{cut(planHead(plan, d), width - 2)}</b>
                  {d && (shut ? ' ▸' : ' ▾')}
                </text>
              </Click>
              {!shut && (
                <box
                  border={['left']}
                  borderColor={d === 'deny' ? C.dim : C.accent}
                  paddingLeft={1}
                  flexShrink={0}
                >
                  <Md
                    text={plan}
                    syntax={syntax}
                  />
                </box>
              )}
            </box>
          )
        }
        return pending ? (
          <Approval e={e} />
        ) : (
          <text
            fg={C.dim}
            marginTop={1}
          >
            {MARK_LOOK.input.glyph} {t('ev.approval')}: {toolLabel(e.tool)} {summary(e.input)}
          </text>
        )
      }
      case 'approval_resolved':
        return (
          <text fg={C.dim}>
            {'  ⎿  '}
            {t(`decision.${e.decision}`)}
          </text>
        )
      case 'question': {
        // a block with a rule, as a plan's: each question under its header chip, then its answer; its options are in the prompt
        const a = n.qa,
          done = !!a || !pending,
          ans = a?.answers
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
            border={['left']}
            borderColor={done ? C.dim : C.accent}
            paddingLeft={1}
          >
            <text
              fg={done ? C.dim : C.accentText}
              wrapMode="none"
            >
              {!done ? (
                <b>? {tn('q.asked', e.questions.length)}</b>
              ) : a && !ans ? (
                `✕ ${t('q.declined')}`
              ) : a ? (
                <>
                  <span fg={C.ok}>✓</span> {t('q.answered')}
                </>
              ) : (
                `? ${tn('q.asked', e.questions.length)}`
              )}
              {!done && <span fg={C.dim}>{`  ${t('q.below')}`}</span>}
            </text>
            {e.questions.map((q, i) => (
              <box
                key={i}
                flexDirection="column"
                flexShrink={0}
              >
                <text fg={done ? C.dim : C.text}>
                  <QChip
                    q={q}
                    dim={done}
                  />
                  {q.text}
                </text>
                {ans && (
                  <text fg={C.dim}>
                    {'  ⎿  '}
                    <span fg={C.bright}>{q.secret ? '••••••' : ans[i]?.join(', ')}</span>
                  </text>
                )}
              </box>
            ))}
          </box>
        )
      }
      case 'answered': // its question's gone from the log; else it shows under the question
        return (
          <text fg={C.dim}>
            {'  ⎿  '}
            {e.answers ? e.answers.map((a) => a.join(', ')).join(' · ') : t('q.declined')}
          </text>
        )
      case 'turn_start':
        return null
      case 'turn_end': {
        const f = turnFoot(e, n.ms)
        const parts = [
          t('ev.turnDone', { n: e.turn }),
          f.took,
          f.at,
          f.model,
          f.cost !== undefined && usd(f.cost),
          f.files && `${tn('count.files', f.files)} +${f.add} −${f.del}`,
        ]
        return (
          <text
            fg={C.dim}
            marginTop={1}
          >
            ── {parts.filter(Boolean).join(' · ')}
          </text>
        )
      }
      case 'status':
        return null
      case 'error':
        return (
          <text
            fg={C.err}
            marginTop={1}
          >
            ✕ {e.message}
          </text>
        )
      case 'handoff':
        return (
          <text
            fg={C.dim}
            marginTop={1}
          >
            ↪ {t('handoff.to', { title: chatNear(e.session, e.to)?.title || e.to, agent: e.agent })}
          </text>
        )
      case 'branch_switch':
        return (
          <text
            fg={C.dim}
            marginTop={1}
            wrapMode="none"
          >
            ⎇ {e.from ? t('pr.switchLine', { from: e.from, to: e.to }) : t('pr.switchLineDetached', { to: e.to })}
          </text>
        )
      case 'moved':
        return (
          <text
            fg={C.dim}
            marginTop={1}
            wrapMode="none"
          >
            ⇄ {t('move.line', { host: e.fromHost })}
          </text>
        )
      case 'cleared':
        return (
          <text
            fg={C.dim}
            marginTop={1}
          >
            ○ {t('chat.cleared')}
          </text>
        )
      case 'todos': {
        // the last list as a checklist, an earlier one as a line
        const c = todoCount(e.items),
          count = `${c.done}/${c.total}`
        if (n.fold)
          return (
            <text
              fg={C.dim}
              marginTop={1}
              wrapMode="none"
            >
              {KIND.todo} {t('todos.updated')} {count}
            </text>
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.dim}>
              <b fg={C.bright}>{t('todos.title')}</b> {count}
            </text>
            <box
              flexDirection="column"
              paddingLeft={2}
              flexShrink={0}
            >
              {e.items.map((x, i) => (
                <text
                  key={i}
                  fg={TODO_FG[x.status][1]}
                >
                  <span fg={TODO_FG[x.status][0]}>{TODO_GLYPH[x.status]}</span>{' '}
                  {x.status === 'active' ? <b>{x.text}</b> : x.text}
                </text>
              ))}
            </box>
          </box>
        )
      }
      case 'rewound':
        return (
          <text
            fg={C.dim}
            marginTop={1}
          >
            ○ {t('fork.line')}
          </text>
        )
      case 'forked':
        return (
          <text
            fg={C.dim}
            marginTop={1}
          >
            ↪ {t('fork.from', { title: chatNear(e.session, e.from)?.title || e.from })}
          </text>
        )
      case 'agent_stopped':
        return (
          <text
            fg={C.warn}
            marginTop={1}
          >
            ■ {tn('stop.line', e.tasks, { why: t(`stop.${e.reason}`) })}
          </text>
        )
      case 'message': // pending: still waiting for the user (/deliver, /discard); resolved: a line, its relay shows the words
        if (!pending)
          return (
            <text
              fg={C.dim}
              marginTop={1}
            >
              ✉ {t('msg.from', { title: e.fromTitle, workspace: e.workspace })}
            </text>
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.accentText}>✉ {t('msg.from', { title: e.fromTitle, workspace: e.workspace })}</text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <text fg={C.dim}>{e.text}</text>
            </Gutter>
            {pending && (
              <text fg={C.warn}>
                {'  ⎿  '}
                {t('msg.tuiWaiting')}
              </text>
            )}
          </box>
        )
      case 'review':
        return <ReviewCard v={e.review} />
      case 'message_sent':
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.dim}>
              ↗ {t('msg.to')} {e.toTitle}
            </text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <text fg={C.dim}>{e.text}</text>
            </Gutter>
          </box>
        )
      case 'message_resolved':
        return (
          <text fg={C.dim}>
            {'  ⎿  '}
            {t(e.delivered ? 'msg.delivered' : 'msg.discarded')}
          </text>
        )
    }
  },
  (a, b) =>
    a.n.e === b.n.e
    && a.n.size === b.n.size
    && a.n.fold === b.n.fold
    && a.pending === b.pending
    && a.open === b.open
    && a.syntax === b.syntax
    && a.width === b.width
    && a.live === b.live,
)

// The chat's review: its latest round in full, the rounds before a line each (workspace.review_dismiss: the app's).
function ReviewCard({ v }: { v: Review }) {
  const last = v.rounds.at(-1)
  if (!last) return null
  const verdict = (r: ReviewRound) =>
    r.pass === null ? (r.error ?? t('review.running')) : t(r.pass ? 'review.approve' : 'review.reject')
  const meta = (r: ReviewRound) =>
    [
      `r${r.round} ${r.sha.slice(0, 7)}`,
      r.since && r.round > 1 ? t('review.since', { what: r.since, n: r.round - 1 }) : null,
      r.posted ? t('review.posted') : null,
    ]
      .filter(Boolean)
      .join(' · ')
  const fg = last.pass === null ? C.dim : last.pass ? C.ok : C.err
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
    >
      <text fg={C.dim}>
        <span fg={fg}>
          ◆ {t('review.action')} · {last.agent} · <b>{verdict(last)}</b>
        </span>
      </text>
      <text fg={C.dim}>
        {'  '}
        {meta(last)}
      </text>
      {last.pass !== null
        && last.criteria
          .filter((c) => !c.pass)
          .map((c) => (
            <text
              key={c.id}
              fg={C.err}
            >
              {'  ✗ '}
              {c.id} {c.text}
            </text>
          ))}
      {v.rounds
        .flatMap((r) => r.findings)
        .map((f) => (
          <text
            key={f.id}
            fg={f.state === 'open' ? C.text : C.dim}
          >
            {'  '}
            {f.state === 'open' ? '●' : f.state === 'fixed' ? '✓' : '–'}{' '}
            <span fg={C.accentText}>
              {f.file}:{f.line}
            </span>{' '}
            {f.text}
            {f.state === 'open' ? ` · ${f.id}` : ''}
            {f.state === 'fixed'
              ? ` · ${t('review.fixed', { sha: (f.sha ?? '').slice(0, 7) })}`
              : f.state === 'dismissed'
                ? ` · ${t('review.dismissed', { reason: f.reason ?? '' })}`
                : ''}
          </text>
        ))}
      {v.rounds
        .slice(0, -1)
        .reverse()
        .map((r) => (
          <text
            key={r.round}
            fg={C.dim}
          >
            {'  '}
            {meta(r)} · {verdict(r)} · {tn('review.findings', r.findings.length)}
          </text>
        ))}
    </box>
  )
}

// Under an entry, a line for each of its events with a part not shown; a click opens it (dump).
export const Omitted = ({ n, dump }: { n: Node; dump: (seq: number) => void }) =>
  omittedOf(n.e, n.res, n.end).map((e) => (
    <Click
      key={e.seq}
      click={(m) => m.button === MouseButton.LEFT && dump(e.seq)}
    >
      <text
        fg={C.dim}
        wrapMode="none"
      >
        {'  ⎿  '}
        {t('ev.omitted', { what: e.omitted! })}
      </text>
    </Click>
  ))

// Under a running turn: a rippling glyph, the turn's verb and age, and a tip; mounted only while it runs, so it
// leaves the tick with it. No token count: the events carry none mid-turn.
const RIPPLE = ['·', '∘', '○', '◯', '○', '∘']
// The chat's Remote Control link (session.remote), opened by a click as the transcript's links are (useLinkClick).
export const RemoteLine = ({ url }: { url: string }) => (
  <text
    fg={C.dim}
    flexShrink={0}
  >
    ⇄ {t('remote.title')}:{' '}
    <a href={url}>
      <span fg={C.link}>
        <u>{url}</u>
      </span>
    </a>
  </text>
)

// step: the turn's current one (steps.ts nowStep), named in place of the verb, with its own age.
export function Working({
  from,
  turn,
  step,
  width,
}: {
  from: number
  turn: number
  step?: ReturnType<typeof nowStep>
  width: number
}) {
  useTick(true)
  const now = Date.now()
  const verbs = t('work.verbs').split('\n'),
    tips = t('work.tipsTui').split('\n')
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
    >
      <text
        fg={C.text}
        wrapMode="none"
      >
        <span fg={C.dim}>{RIPPLE[Math.floor(now / 120) % RIPPLE.length]}</span>{' '}
        {step ? cut(step.text, width - 16) : verbs[turn % verbs.length]}…{' '}
        <span fg={C.dim}>({fmtDuration(now - Math.min(now, step?.at ?? from))})</span>
      </text>
      <text fg={C.dim}>
        {'  ⎿  '}
        {t('work.tip')}: {tips[turn % tips.length]}
      </text>
    </box>
  )
}

// The workspace's PR (by its live branch) and the open stack around it, bottom to top; [ and ] step through it.
export function wsStack(h: HostState, w: Workspace, st: WorkspaceStatus | null) {
  const list = prsOf(h.name, w.projectId)
  const pr = prOf(list?.prs ?? [], st?.branch ?? w.branch, w.createdAt)
  return { list, pr, stack: pr ? stackOf(list!.prs, pr) : null }
}

// Main view on a workspace row: what the tree knows about it, then workspace.status once loaded. busy: the
// workspace.git op running (f P U).
export function WsInfo({
  h,
  w,
  st,
  busy,
}: {
  h: HostState
  w: Workspace
  st: WorkspaceStatus | null
  busy?: 'fetch' | 'pull' | 'push'
}) {
  const ss = h.sessions.filter((s) => s.workspace.id === w.id)
  const line = (k: string, v: string) => (
    <text
      key={k}
      fg={C.text}
      flexShrink={0}
    >
      <span fg={C.dim}>{k}: </span>
      {v}
    </text>
  )
  const { list, pr, stack } = wsStack(h, w, st)
  const holder = (p: PullRequest) =>
    h.workspaces.find(
      (x) => x.id !== w.id && x.projectId === w.projectId && !x.archivedAt && prOf([p], x.branch, x.createdAt),
    )
  const prState = (p: PullRequest) => t(`pr.state.${p.state === 'open' && p.draft ? 'draft' : p.state}`)
  return (
    <box flexDirection="column">
      {line(t('common.host'), h.name)}
      {w.branch ? line(t('common.branch'), w.branch + (st?.upstream ? ` → ${st.upstream}` : '')) : null}
      {st && st.branch !== null && st.upstream !== undefined ? (
        <text
          fg={st.sync && !(st.sync.ahead && st.sync.behind) ? C.text : C.warn}
          flexShrink={0}
        >
          <span fg={C.dim}>{t('git.sync')}: </span>
          {st.sync ? `↑${st.sync.ahead} ↓${st.sync.behind} ` : ''}
          {syncState(st)}
          {st.origin ? (
            <span fg={C.dim}>
              {' '}
              · {t('git.fetched')} {st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}
            </span>
          ) : null}
        </text>
      ) : null}
      {busy ? (
        <text
          fg={C.accentText}
          flexShrink={0}
        >
          {t(`git.${busy === 'fetch' ? 'fetching' : busy === 'pull' ? 'pulling' : 'pushing'}`)}
        </text>
      ) : null}
      {st?.op ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t(st.conflicts?.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: st.conflicts?.length ?? 0 })}
        </text>
      ) : null}
      {line(t('common.path'), w.dir)}
      {w.port === undefined ? null : line(t('tui.portLabel'), String(w.port))}
      {line(t('dock.setup'), setupText(w.setup))}
      {st && (st.baseBranch ?? st.baseSha)
        ? line(
            t('tui.base'),
            `${st.baseBranch ?? st.baseSha!.slice(0, 8)}${st.ahead === null ? '' : ` ↑${st.ahead} ↓${st.behind ?? 0}`}`,
          )
        : null}
      {st?.dirty ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('tui.dirty', { n: st.dirty })}
        </text>
      ) : null}
      {w.archivedAt ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('side.archivedNote')}
        </text>
      ) : null}
      {list?.error && w.branch ? (
        <text
          fg={C.err}
          flexShrink={0}
        >
          {t('panel.tab.pr')}: {list.error}
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.text}
          flexShrink={0}
          wrapMode="none"
        >
          <span fg={C.dim}>{t('panel.tab.pr')}:</span>
          {prChip(pr)}
          {pr.title}{' '}
          <span fg={C.dim}>
            {[prState(pr), pr.checks && t(`pr.checks.${pr.checks}`), pr.review && t(`pr.review.${pr.review}`)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {'    '}
          {pr.url}
        </text>
      ) : null}
      {stack ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {t('pr.stack')} · [ ] · {stack[0]!.base}
        </text>
      ) : null}
      {stack?.map((p) => {
        const other = p === pr ? undefined : holder(p)
        return (
          <text
            key={p.number}
            fg={p === pr ? C.accentText : C.text}
            flexShrink={0}
            wrapMode="none"
          >
            {p === pr ? '›' : ' '}
            {prChip(p)}
            {p.title}{' '}
            <span fg={C.dim}>{p === pr ? t('pr.here') : other ? t('pr.inWs', { name: other.name }) : p.head}</span>
          </text>
        )
      })}
      <text
        fg={C.dim}
        marginTop={1}
        flexShrink={0}
      >
        {tn('count.chats', ss.length)}
      </text>
      {ss.map((s) => {
        const cost = st?.sessions.find((x) => x.id === s.id)?.costUsd
        return (
          <text
            key={s.id}
            fg={C.text}
            flexShrink={0}
          >
            {'  '}
            {GLYPH[s.status]} {s.id} {s.title}{' '}
            <span fg={C.dim}>
              {s.agent}
              {cost ? ` · ${usd(cost)}` : ''}
            </span>
          </text>
        )
      })}
    </box>
  )
}

export interface Field {
  key: string
  label: string
  choices?: string[] // cycled with left/right
  shown?: string // read-only text; enter opens a menu for it
  node?: (focused: boolean) => ReactNode // its own editor in place of the one-line input (rows tall)
  rows?: number
}

// width: the popup's inside; a choices row too wide for it shows a window around the pick (keys.ts choiceLine).
export function Form({
  fields,
  values,
  focus,
  width,
  onInput,
  onSubmit,
  pick,
}: {
  fields: Field[]
  width: number
  values: Record<string, string>
  focus: number
  onInput: (k: string, v: string) => void
  onSubmit: (k: string, v: string) => void
  pick: (i: number) => void
}) {
  const lw = Math.max(...fields.map((f) => f.label.length)) + 3
  return (
    <box
      flexDirection="column"
      flexGrow={1}
    >
      {fields.map((f, i) => (
        <Click
          key={f.key}
          height={f.rows ?? 1}
          flexShrink={1}
          click={() => pick(i)}
        >
          <text
            fg={i === focus ? C.accentText : C.dim}
            width={lw}
            flexShrink={0}
            wrapMode="none"
          >
            {i === focus ? '›' : ' '} {f.label}
          </text>
          {f.node ? (
            f.node(i === focus)
          ) : f.shown !== undefined ? (
            <text
              fg={C.text}
              wrapMode="none"
            >
              {f.shown}
              {i === focus ? (
                <span fg={C.dim}>
                  {'  '}
                  {t('tui.enterOpen')}
                </span>
              ) : null}
            </text>
          ) : f.choices ? (
            <text
              fg={C.text}
              wrapMode="none"
            >
              {choiceLine(f.choices, values[f.key], width - lw)}
            </text>
          ) : (
            <input
              focused={i === focus}
              value={values[f.key] ?? ''}
              flexGrow={1}
              onInput={(v) => onInput(f.key, v)}
              onSubmit={(v: unknown) => onSubmit(f.key, v as string)}
            />
          )}
        </Click>
      ))}
    </box>
  )
}

// An empty chat view's one duck (as the app's empty chat), its beak in the accent, and a line under it.
const DUCK = ['    __', '___( o)', '\\ <_. )', " `---'"]
export function Duck({ line }: { line: string }) {
  const pad = ' '.repeat(Math.max(0, Math.floor((cols(line) - 8) / 2))) // the duck over the line's middle
  return (
    <box
      flexGrow={1}
      justifyContent="center"
      alignItems="center"
    >
      <box
        flexDirection="column"
        flexShrink={0}
      >
        {[...DUCK, '', line].map((l, i) => (
          <text
            key={i}
            height={1}
            fg={C.dim}
            flexShrink={0}
            wrapMode="none"
          >
            {i < DUCK.length ? pad : ''}
            {l}
            {i === 1 && <span fg={C.accent}>{'>'}</span>}
          </text>
        ))}
      </box>
    </box>
  )
}

export function Trust({ p, v }: { p: Project; v: SettingsView | null }) {
  const tr = v?.trust
  return (
    <box
      flexDirection="column"
      flexGrow={1}
    >
      <text
        flexShrink={0}
        fg={C[TRUST_LOOK[p.trustColor].role]}
      >
        {TRUST_LOOK[p.trustColor].glyph} {t(`trust.${p.trustColor}`)}
      </text>
      {(['trusted', 'ask', 'unsafe'] as const).map((m) => (
        <text
          key={m}
          flexShrink={0}
          fg={m === p.trustMode ? C.accentText : C.dim}
        >
          {m === p.trustMode ? '›' : ' '} {t(`trust.mode.${m}`)} <span fg={C.dim}>{t(`settings.project.${m}`)}</span>
        </text>
      ))}
      {v ? (
        <>
          <text
            flexShrink={0}
            marginTop={1}
            fg={C.text}
          >
            {v.source ?? t('settings.project.none')}
            {tr ? ` · ${t(`settings.project.state.${tr.state}`)}` : ''}
            {tr?.hash ? ` · ${tr.hash.slice(0, 12)}` : ''}
          </text>
          {v.error ? (
            <text
              flexShrink={0}
              fg={C.err}
            >
              {v.error}
            </text>
          ) : null}
          {v.warning ? (
            <text
              flexShrink={0}
              fg={C.warn}
            >
              {v.warning}
            </text>
          ) : null}
          {p.trustMode === 'unsafe' && v.fileText !== undefined ? (
            <text
              flexShrink={0}
              fg={C.err}
            >
              {t('settings.project.unsafeIgnored')}
            </text>
          ) : null}
          <box
            border
            borderColor={C.dim}
            flexGrow={1}
          >
            <scrollbox flexGrow={1}>
              <text
                flexShrink={0}
                fg={v.fileText === undefined ? C.dim : C.text}
              >
                {v.fileText ?? t('settings.project.noFile')}
              </text>
            </scrollbox>
          </box>
        </>
      ) : (
        <text
          flexShrink={0}
          fg={C.dim}
        >
          …
        </text>
      )}
    </box>
  )
}

// The one popup frame (menu, confirm, form, tasks): centred over everything, esc closes.
export function Popup({
  title,
  cols,
  rows,
  height,
  width = 100,
  hint,
  children,
}: {
  title: string
  cols: number
  rows: number
  height: number
  width?: number
  hint: string
  children: ReactNode
}) {
  const w = Math.max(3, Math.min(cols - 4, width))
  const h = Math.max(3, Math.min(rows - 2, height))
  return (
    <box
      position="absolute"
      left={Math.max(0, Math.floor((cols - w) / 2))}
      top={Math.max(0, Math.floor((rows - h) / 2))}
      width={w}
      height={h}
      zIndex={10}
      border
      borderColor={C.accent}
      backgroundColor={C.bg}
      title={title.includes(' › ') ? cutStart(title, w - 4) : cut(title, w - 4)}
      flexDirection="column"
    >
      <box
        flexDirection="column"
        flexGrow={1}
      >
        {children}
      </box>
      <text
        fg={C.dim}
        flexShrink={0}
        wrapMode="none"
      >
        {cut(hint, w - 2)}
      </text>
    </box>
  )
}

// Menu body: a filter (or path) line, then the matching items with the selection in view.
export function MenuList({
  q,
  items,
  idx,
  height,
  prompt = '/',
  pick,
}: {
  q: string
  items: { left: string; right: string; fg?: string; glyph?: [string, string] }[]
  idx: number
  height: number
  prompt?: string
  pick: (i: number) => void
}) {
  const start = windowStart(idx, items.length, height)
  return (
    <>
      <text
        fg={q ? C.text : C.dim}
        flexShrink={0}
        wrapMode="none"
      >
        {prompt} {q}
      </text>
      {items.length ? (
        items.slice(start, start + height).map((it, i) => (
          <Click
            key={start + i}
            flexDirection="column"
            click={() => pick(start + i)}
          >
            {textRow(String(start + i), it.left, it.right, it.fg, it.glyph).node(start + i === idx, true)}
          </Click>
        ))
      ) : (
        <text
          fg={C.dim}
          flexShrink={0}
        >
          {t('tui.nothing')}
        </text>
      )}
    </>
  )
}
