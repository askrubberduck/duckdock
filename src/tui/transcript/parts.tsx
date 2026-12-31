// The transcript's shared parts: the gutter, a message (NoteBlock), a running command's age, end and live output
// (RunAge, RunEndText, Live, LiveBlocks), the step marks and kinds. Entry (transcript/transcript.tsx) and the events use them.

import { MouseButton, type SyntaxStyle } from '@opentui/core'
import { type ReactNode, useEffect } from 'react'

import type { ContextLine } from '../../client/chat/context.ts'
import { type Note, noteArrow } from '../../client/chat/note.ts'
import { liveLines, runEnd, type StepKind } from '../../client/chat/steps.ts'
import { planHead } from '../../client/chat/tools.ts'
import { spinFrame, useElapsed } from '../../client/clock.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { stepLook } from '../../client/look.ts'
import { followCall } from '../../client/running.ts'
import { type liveBlocks, state } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import { t, tn } from '../../i18n/index.ts'
import { type SessionId } from '../../protocol.ts'
import { cut } from '../keys.ts'
import { C, Click } from '../views.tsx'
import { Md, TicketText } from './text.tsx'

export const Gutter = ({ g, fg, top = 0, children }: { g: string; fg: string; top?: number; children: ReactNode }) => (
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
// A message that came to the chat or left it (client/chat/note.ts): ┃ in its source's colour down its head and its text, 3
// rows until open; one that only reminds or informs is one row, a tool's. raw: the text as the agent got it, frame and
// all, shown open; foot: a line under it. A click on the other chat opens it (go).
const FOLD = 3
export function NoteBlock({
  n,
  ts,
  open,
  width,
  toggle,
  go,
  raw,
  foot,
}: {
  n: Note
  ts: number
  open: boolean
  width: number
  toggle?: () => void
  go?: (id: SessionId) => void
  raw?: string
  foot?: ReactNode
}) {
  const fg = C[n.tone],
    click = (m: { button: number }) => m.button === MouseButton.LEFT && toggle?.()
  const head = (
    <box
      flexDirection="row"
      flexShrink={0}
    >
      <text
        flexShrink={0}
        height={1}
        fg={C.dim}
      >
        <span fg={fg}>{`${n.glyph} ${noteArrow(n)}`}</span> <b>{n.label}</b>
      </text>
      {n.chat && (
        <Click
          flexShrink={1}
          click={(m) => void (m.button === MouseButton.LEFT && go?.(n.chat!.id))}
        >
          <text
            height={1}
            wrapMode="none"
            fg={C.link}
          >
            {` ${n.chat.title}`}
          </text>
        </Click>
      )}
      <text
        flexGrow={1}
        flexShrink={1}
        height={1}
        wrapMode="none"
        fg={C.dim}
      >
        {n.by && ` ${n.by}`}
        {n.ticket && (
          <>
            {' '}
            <TicketText s={n.ticket} />
          </>
        )}
        {n.state && <span fg={C[n.state.role ?? 'muted']}>{` · ${n.state.text}`}</span>}
        {n.quiet && `: ${n.text.split('\n', 1)[0]}`}
      </text>
      <text
        flexShrink={0}
        fg={C.faint}
      >
        {` ${fmtTime(ts)}`}
      </text>
    </box>
  )
  const framed = open && raw !== undefined && <text fg={C.dim}>{raw}</text>
  if (n.quiet)
    return (
      <Click
        flexDirection="column"
        marginTop={1}
        click={click}
      >
        {head}
        {framed && (
          <Gutter
            g="  ⎿  "
            fg={C.dim}
          >
            {framed}
          </Gutter>
        )}
      </Click>
    )
  // rows the title and the text wrap to at this width, about (a long one folds)
  const rows = [...(n.title ? [n.title] : []), ...n.text.split('\n')].reduce(
    (a, l) => a + Math.max(1, Math.ceil(l.length / Math.max(1, width - 2))),
    0,
  )
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
      border={['left']}
      borderStyle="heavy"
      borderColor={fg}
      paddingLeft={1}
    >
      {head}
      {n.quote && (
        <text
          fg={C.dim}
          wrapMode="none"
        >
          {cut(n.quote, width - 2)}
        </text>
      )}
      <text
        fg={C.text}
        {...(!open && rows > FOLD && { height: FOLD })}
      >
        {n.title && (
          <b>
            <TicketText s={n.title} />
            {n.text && '\n'}
          </b>
        )}
        <TicketText s={n.text} />
      </text>
      {(raw !== undefined || rows > FOLD) && (
        <Click click={click}>
          <text
            fg={C.dim}
            height={1}
          >
            {open ? '▾' : '▸'} {t(raw !== undefined ? 'msg.asGot' : open ? 'lane.less' : 'lane.more')}
          </text>
        </Click>
      )}
      {framed}
      {foot}
    </box>
  )
}
export const SHELL = 20 // a shell's output lines shown while not open
const LIVE = 5 // a running command's last output lines shown under its row
export function RunAge({ from }: { from: number }) {
  const age = useElapsed(from)
  return (
    <text
      fg={C.dim}
      wrapMode="none"
      flexShrink={0}
    >
      {' '}
      {spinFrame()} {age}
    </text>
  )
}
export const RunEndText = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
  ms === undefined ? null : (
    <text
      fg={ok ? C.dim : C.err}
      wrapMode="none"
      flexShrink={0}
    >
      {' '}
      {runEnd(ms, ok, code)}
    </text>
  )
// A running command's output so far (store.ts outputOf): its last lines.
export function Live({ id, tail }: { id: string; tail?: string }) {
  useEffect(() => followCall(state.selected, id), [id])
  return tail ? (
    <Gutter
      g="  ⎿  "
      fg={C.dim}
    >
      <text fg={C.dim}>{liveLines(tail, LIVE).join('\n')}</text>
    </Gutter>
  ) : null
}
// The blocks the agent is still writing (store.ts liveBlocks): its thinking's latest line, its text with a cursor. sub:
// a sub-agent's, under its open call's steps, each behind ⎿.
export type LiveBlock = ReturnType<typeof liveBlocks>[number]
export function LiveBlocks({ blocks, width, sub }: { blocks: LiveBlock[]; width: number; sub?: boolean }) {
  return blocks.map((x, i) => {
    const row =
      x.kind === 'thinking' ? (
        <text
          fg={C.dim}
          wrapMode="none"
        >
          {cut(`${sub ? '' : '  '}${t('step.thinkingLive')} ${x.line}`, width - (sub ? 5 : 0))}
        </text>
      ) : (
        <text>
          {x.text.trimEnd()}
          <span fg={C.dim}>▍</span>
        </text>
      )
    return sub ? (
      <Gutter
        key={i}
        g="  ⎿  "
        fg={C.dim}
      >
        {row}
      </Gutter>
    ) : x.kind === 'text' ? (
      <Gutter
        key={i}
        g="● "
        fg={C.text}
        top={1}
      >
        {row}
      </Gutter>
    ) : (
      <box
        key={i}
        marginTop={1}
      >
        {row}
      </box>
    )
  })
}
// A collapsed output in one row: its first line, clipped by the row, then how many lines follow.
export function FirstLine({ out, fg }: { out: string; fg: string }) {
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
export const KIND: Record<StepKind, string> = {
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
// A step's mark (look.ts stepLook): ✕ failed, in err; else its own (its kind's glyph, the ●, a command's !), muted.
export const StepMark = ({ l, own }: { l: ReturnType<typeof stepLook>; own: string }) => (
  <span fg={l.state === 'err' ? C.err : C.dim}>{l.state === 'err' ? '✕' : own}</span>
)
export const hostNear = (near: string) => state.hosts.find((h) => h.sessions.some((s) => s.id === near))
// A handoff's other end: that chat on the host of chat `near`, or undefined once it is gone.
export const chatNear = (near: string, id: string) => hostNear(near)?.sessions.find((s) => s.id === id)
// Its name and agent, once it is gone too.
export const namedNear = (near: string, id: string) => {
  const h = hostNear(near)
  return h && chatNamed(h, id)
}
// Where a chat or a message came from (client/chat/context.ts): one line, its text on a click.
export function CtxRow({
  near,
  c,
  open,
  toggle,
  go,
  width,
}: {
  near: string // the chat it is in
  c: ContextLine
  open: boolean
  toggle?: () => void
  go?: (id: SessionId) => void
  width: number
}) {
  const lead = `${c.parts.length ? (open ? '▾' : '▸') : ' '} ⑂ ${c.label}`,
    facts = c.facts.map((x) => ` · ${x}`).join(''),
    id = c.chat?.id && chatNear(near, c.chat.id)?.id // gone: its name alone
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      <Click click={(m) => m.button === MouseButton.LEFT && toggle?.()}>
        <text
          fg={C.dim}
          wrapMode="none"
          flexShrink={0}
        >
          {lead}
        </text>
        {c.chat && (
          <Click
            flexShrink={0}
            click={(m) => {
              if (m.button !== MouseButton.LEFT || !id) return
              m.stopPropagation() // the line stays as it is
              go?.(id)
            }}
          >
            <text
              fg={id ? C.link : C.dim}
              wrapMode="none"
            >
              {` ${cut(c.chat.title, Math.max(8, width - lead.length - facts.length - 1))}`}
            </text>
          </Click>
        )}
        <text
          fg={C.dim}
          wrapMode="none"
        >
          {facts}
        </text>
      </Click>
      {open
        && c.parts.map((p) => (
          <box
            key={p.label}
            border={['left']}
            borderColor={C.dim}
            paddingLeft={1}
            flexDirection="column"
            flexShrink={0}
          >
            <text fg={C.dim}>
              <b>{p.label}</b>
            </text>
            <text fg={C.dim}>{p.text}</text>
          </box>
        ))}
    </box>
  )
}
// A plan in the transcript, two lines (planHead), then its body on a rule. from: where it came from;
// run: who runs it; say: the refusal's comment. toggle: a click folds it (▸/▾); without one it stays open.
export function PlanBlock({
  plan,
  ans,
  from,
  run,
  say,
  open,
  toggle,
  denied,
  width,
  syntax,
  top = 0,
}: {
  plan: string
  ans?: Parameters<typeof planHead>[1]
  from?: string
  run?: ReactNode
  say?: string
  open: boolean
  toggle?: () => void
  denied?: boolean
  width: number
  syntax: SyntaxStyle
  top?: number
}) {
  const h = planHead(plan, ans),
    done = h.outcome && `${h.outcome.glyph} ${h.outcome.text}`,
    facts = cut([from, h.name].filter(Boolean).join(' · '), width - 2)
  return (
    <box
      flexDirection="column"
      marginTop={top}
      flexShrink={0}
    >
      <Click
        flexDirection="column"
        click={(m) => m.button === MouseButton.LEFT && toggle?.()}
      >
        <text wrapMode="none">
          <span fg={denied ? C.dim : C.plan}>{toggle ? (open ? '▾' : '▸') : '◇'}</span>{' '}
          <b fg={C.text}>{cut(h.title, width - 4 - (done?.length ?? 0))}</b>
          {h.outcome && <span fg={C[h.outcome.role]}>{`  ${done}`}</span>}
        </text>
        {(facts || run) && (
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {`  ${facts}`}
            {facts && run && ' · '}
            {run}
          </text>
        )}
        {say && <text fg={C.dim}>{`  «${say}»`}</text>}
      </Click>
      {open && (
        <box
          border={['left']}
          borderColor={denied ? C.dim : C.plan}
          paddingLeft={1}
          flexShrink={0}
        >
          <Md
            text={h.body}
            syntax={syntax}
          />
        </box>
      )}
    </box>
  )
}
