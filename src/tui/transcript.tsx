import {
  getLinkId,
  MouseButton,
  TargetChannel,
  type MouseEvent,
  type OptimizedBuffer,
  type SyntaxStyle,
} from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { createContext, memo, useContext, useEffect, useRef, type ReactNode } from 'react'

import { artName } from '../client/artifacts.ts'
import { boardRuns, fromOf, quoteOf, who } from '../client/board.ts'
import { useElapsed } from '../client/clock.ts'
import { sentRefs } from '../client/complete.ts'
import {
  AGENT_NAME,
  ctxSize,
  FROM_LOOK,
  fmtTime,
  MARK_LOOK,
  msgHead,
  msgState,
  prevModels,
  stepLook,
  turnFoot,
} from '../client/look.ts'
import { commentAt, msgSegs } from '../client/quotes.ts'
import { answeredBy } from '../client/rules-edit.ts'
import {
  agentNow,
  callRuns,
  agentUses,
  saidBySub,
  agentWho,
  bgEnd,
  denied,
  doneStep,
  doneTitle,
  exitCode,
  failReason,
  foldHead,
  liveLines,
  quietOut,
  readNote,
  runEnd,
  stepOf,
  thinkStep,
  TODO_GLYPH,
  todoCount,
  withWho,
  type StepKind,
} from '../client/steps.ts'
import {
  imgExt,
  isAgentTool,
  kb,
  type liveBlocks,
  key,
  noticeLine,
  report,
  sessionOf,
  state,
  summary,
} from '../client/store.ts'
import { ticketSpans, useTicketsSeen } from '../client/ticket-links.ts'
import { changeAt, planHead, disputeState, toolArg, toolLabel } from '../client/tools.ts'
import {
  type Ev,
  type Group,
  type Item,
  type Thread,
  collapse,
  foldThreads,
  foldPreview,
  groupTurns,
  lineAsk,
  openKey,
  ctxKey,
  ctxParts,
  planKey,
  refsKey,
  rowKey,
  type OpenKey,
  omittedIn,
  planItem,
  verdictCall,
} from '../client/transcript.ts'
import { locale, t, tn } from '../i18n/index.ts'
import { type FactoryItem, type Session, type SessionEvent, type SessionId, type UserOrigin } from '../protocol.ts'
import { LineQuestion, Verdict, Diff, Approval, QChip, ReviewCard } from './cards.tsx'
import { cut, spinFrame, width as cols } from './keys.ts'
import { mdNode, ticketMd } from './md.ts'
import { C, Click } from './views.tsx'

// What the chat screen knows of each call by its id, for a fold's steps (its own entry's props): its output so far,
// whether a background task carries it on, its sub-agent's blocks; and the dump of an event not shown in full.
export type StepLive = {
  live: (id: string) => string | undefined
  bg: (id: string) => boolean
  sub: (i: Item) => LiveBlock[] | undefined
  dump: (seq: number) => void
}
export const StepsLive = createContext<StepLive | undefined>(undefined)
// The open chat's factory item (its lane's): where a dispute stands (disputeState).
export const LineItem = createContext<Pick<FactoryItem, 'dispute'> | undefined>(undefined)
// The Labs' artifacts, as App read them on the last prefs change: a context, so a memo'd entry follows a toggle.
export const ArtifactsLab = createContext(false)
// A handoff's other end: that chat on the host of chat `near`, or undefined once it is gone.
export const chatNear = (near: string, id: string) =>
  state.hosts.find((h) => h.sessions.some((s) => s.id === near))?.sessions.find((s) => s.id === id)

// A transcript entry: an item of the shared model (client/transcript.ts), a run of back-to-back steps (collapse), or a
// run of board posts with one chat (boardRuns), one line at its last member (foldThreads).
export type Shown = Item | Group | Thread
// The transcript's turns, each with its shown items, and prev: the latest earlier turn's model (look.ts turnFoot names
// the model only when it changes). cuts: when lane cards came; grouped: the human's groupSteps (collapse).
export function turnsOf(es: SessionEvent[], cuts: number[] = [], grouped = true) {
  const ts = groupTurns(es),
    shown = foldThreads(
      ts.map((x, n) => collapse(x, cuts, n === ts.length - 1, grouped)),
      boardRuns(es),
    ),
    prev = prevModels(es)
  return ts.map((turn, n) => ({ turn, shown: shown[n]!, prev: turn.end && prev.get(turn.end.seq) }))
}
// An entry's place (its box's id, ev-<seq>): a thread's at its last member, where it shows.
export const seqAt = (i: Shown) => (i.k === 'thread' ? i.items.at(-1)!.seq : i.seq)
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
// Its ticket keys link (ticketMd).
export const Md = memo(function Md({ text, syntax }: { text: string; syntax: SyntaxStyle }) {
  useTicketsSeen()
  return (
    <markdown
      content={ticketMd(text)}
      syntaxStyle={syntax}
      fg={C.text}
      renderBlock={MD}
    />
  )
})
// The human's text: the tags hostd read (sentRefs) link by their tag, openLink opening a chat or a file (app.tsx
// openTag); the rest as TicketText.
function RefText({ s, session }: { s: string; session: SessionId }) {
  let at = 0
  return [
    ...sentRefs(s, session).flatMap((r) => {
      const tag = s.slice(r.from, r.to),
        head = s.slice(at, r.from)
      at = r.to
      return [
        <TicketText
          key={`t${r.from}`}
          s={head}
        />,
        <a
          key={r.from}
          href={tag}
        >
          <span fg={C.link}>
            <u>{tag}</u>
          </span>
        </a>,
      ]
    }),
    <TicketText
      key="end"
      s={s.slice(at)}
    />,
  ]
}
// Plain text in a <text> with its ticket keys that link (ticket-links.ts) underlined in the accent, a click opening
// the key's popup (openLink, as Md's).
export function TicketText({ s }: { s: string }) {
  useTicketsSeen()
  return ticketSpans(s).map((x, i) =>
    typeof x === 'string' ? (
      x
    ) : (
      <a
        key={i}
        href={x.ref.key}
      >
        <span fg={C.link}>
          <u>{x.raw}</u>
        </span>
      </a>
    ),
  )
}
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
// A message hostd sent the chat (fromOf). Asking for work: ┃ in its source's colour down its head and its text, 3 rows
// until open; else one row, a tool's. Open (a click): the text the agent got, frame and all. A click on the sender
// chat opens it (go).
const FOLD = 3
function From({
  e,
  o,
  open,
  width,
  toggle,
  go,
}: {
  e: Extract<SessionEvent, { type: 'user' }>
  o: UserOrigin
  open: boolean
  width: number
  toggle?: (key: OpenKey) => void
  go?: (id: SessionId) => void
}) {
  const f = fromOf(o),
    fg = C[f.tone],
    at = ` ${fmtTime(e.ts)}`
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
        <span fg={fg}>{f.glyph}</span> <b>{f.label}</b>
        {f.named ? ' ' : ' · '}
      </text>
      {f.chat && (
        <Click
          flexShrink={0}
          click={(m) => void (m.button === MouseButton.LEFT && go?.(f.chat!.id))}
        >
          <text
            height={1}
            fg={C.link}
          >
            {f.chat.title}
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
        {f.by}
        {f.what
          && (f.strip
            ? `${f.chat || f.by ? (f.named ? ' · ' : ' ') : ''}${f.what}`
            : `${f.what}: ${f.text.split('\n', 1)[0]}`)}
        {f.ticket && (
          <>
            {' '}
            <TicketText s={f.ticket} />
          </>
        )}
      </text>
      <text fg={C.faint}>{at}</text>
    </box>
  )
  const framed = open && <text fg={C.dim}>{e.text}</text>
  if (!f.strip)
    return (
      <Click
        flexDirection="column"
        marginTop={1}
        click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}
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
  // rows the text wraps to at this width, about (a long one folds)
  const rows = f.text.split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(l.length / Math.max(1, width - 2))), 0)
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
      <text
        fg={C.text}
        {...(!open && rows > FOLD && { height: FOLD })}
      >
        <TicketText s={f.text} />
      </text>
      <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}>
        <text
          fg={C.dim}
          height={1}
        >
          {open ? '▾' : '▸'} {t('msg.asGot')}
        </text>
      </Click>
      {framed}
    </box>
  )
}
const SHELL = 20 // a shell's output lines shown while not open
const LIVE = 5 // a running command's last output lines shown under its row
function GroupBody({
  group,
  open,
  opens,
  expand,
  ...rest
}: { group: Group; open: boolean; opens?: ReadonlyMap<OpenKey, boolean>; expand: () => void } & Pick<
  Parameters<typeof Entry>[0],
  'syntax' | 'width' | 'toggle' | 'turn' | 'go'
>) {
  const x = useContext(StepsLive)
  const preview = open ? undefined : foldPreview(group)
  if (!open && !preview) return null
  return (
    <box
      flexDirection="column"
      border={['left']}
      borderColor={C.dim}
      paddingLeft={1}
      flexShrink={0}
    >
      {preview ? (
        <>
          {preview.text && (
            <Click click={(m) => m.button === MouseButton.LEFT && expand()}>
              <text
                fg={C.dim}
                wrapMode="none"
              >
                {cut(`↳ ${preview.text}`, rest.width)}
              </text>
            </Click>
          )}
          {preview.tool && (
            <box
              key={preview.tool.seq}
              flexDirection="column"
              flexShrink={0}
            >
              <Entry
                lang={locale()}
                i={preview.tool}
                pending={false}
                open={false}
                compact
                syntax={rest.syntax}
                width={rest.width}
                turn={rest.turn}
                bg={!!x?.bg(preview.tool.id)}
              />
            </box>
          )}
        </>
      ) : (
        group.items.map((k) => {
          const id = k.k === 'tool' ? k.id : k.k === 'shell' ? k.e.id : undefined
          return (
            <box
              key={k.seq}
              flexDirection="column"
              flexShrink={0}
            >
              <Entry
                lang={locale()}
                i={k}
                pending={false}
                open={opens?.get(openKey(k)) ?? !opens}
                {...rest}
                live={id ? x?.live(id) : undefined}
                bg={k.k === 'tool' && !!k.call && !!x?.bg(k.id)}
                sub={x?.sub(k)}
              />
              {x && (
                <Omitted
                  evs={omittedIn(k)}
                  dump={x.dump}
                />
              )}
            </box>
          )
        })
      )}
    </box>
  )
}
function RunAge({ from }: { from: number }) {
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
const RunEndText = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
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
const Live = ({ tail }: { tail?: string }) =>
  tail ? (
    <Gutter
      g="  ⎿  "
      fg={C.dim}
    >
      <text fg={C.dim}>{liveLines(tail, LIVE).join('\n')}</text>
    </Gutter>
  ) : null
// The blocks the agent is still writing (store.ts liveBlocks): its thinking's latest line, its text with a cursor. sub:
// a sub-agent's, under its open call's steps, each behind ⎿.
type LiveBlock = ReturnType<typeof liveBlocks>[number]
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
// A step's mark (look.ts stepLook): ✕ failed, in err; else its own (its kind's glyph, the ●, a command's !), muted.
const StepMark = ({ l, own }: { l: ReturnType<typeof stepLook>; own: string }) => (
  <span fg={l.state === 'err' ? C.err : C.dim}>{l.state === 'err' ? '✕' : own}</span>
)
// Claude Code's look: ● text as markdown, ● Tool(arg) with ⎿ its result, a blank row between entries. open: results
// in full and subagent steps nested, else first lines and a count.
// width: the transcript's, for the one-line tool headers. A step is one row until open: its kind, title, preview and,
// at the right, an edit's +/- or a failure's line; a click on it (toggle) opens that one alone.
// live: a running shell's or call's output so far; turn: the entry is in the chat's live turn. ask: the chat's open
// factory_ask (Session.asking), on its call.
export const Entry = memo(
  function Entry({
    i,
    pending,
    open,
    compact,
    syntax,
    width,
    toggle,
    live,
    turn,
    bg,
    sub,
    ask,
    go,
    opens,
    ctxOpen,
    refsOpen,
    planOpen,
  }: {
    lang?: string // locale(): a language switch renders the entry again
    i: Shown
    pending: boolean
    open: boolean
    compact?: boolean
    syntax: SyntaxStyle
    width: number
    toggle?: (key: OpenKey, shown?: boolean) => void
    live?: string
    turn?: boolean // its turn is the chat's live one (callRuns)
    bg?: boolean // a running background task carries its call on (store.ts taskRuns): it runs past its turn
    sub?: LiveBlock[] // an Agent call's: its sub-agent's blocks still being written
    ask?: Session['asking']
    go?: (id: SessionId) => void // opens a chat of this host (a received message's sender)
    opens?: ReadonlyMap<OpenKey, boolean> // a thread's or a group's: its members opened one by one; none: as the group
    ctxOpen?: boolean // a user item's context shown (ctxKey)
    refsOpen?: boolean // its tags' snapshots shown (refsKey)
    planOpen?: boolean // a plan mirror's block shown (planKey)
  }): ReactNode {
    const item = useContext(LineItem),
      arts = useContext(ArtifactsLab),
      own = openKey(i)
    if (i.k === 'thread') {
      // a run of board posts with one chat (DD-178): one line; open, its posts and wakes as they show alone
      const r = i.run,
        span = ` ${fmtTime(r.from)}–${fmtTime(r.to)}`,
        label = `${t('say.thread')} `,
        lead = 4 + label.length // ▸ # label
      const head = (
        <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(own)}>
          <text
            fg={C.dim}
            wrapMode="none"
            flexShrink={1}
          >
            {open ? '▾ ' : '▸ '}
            <span fg={C[FROM_LOOK.board.tone]}>{FROM_LOOK.board.glyph}</span>
            {cut(` ${label}`, width - 3)}
            <span fg={C.link}>{cut(r.chat.title, width - lead)}</span>
            {cut(
              ` · ${tn('say.threadOf', r.seqs.length, { text: r.last })}`,
              width - lead - r.chat.title.length - span.length,
            )}
            {span}
          </text>
        </Click>
      )
      const one = (k: Item) => (
        <Entry
          lang={locale()}
          key={k.seq}
          i={k}
          pending={false}
          open={!!opens?.get(openKey(k))}
          syntax={syntax}
          width={width}
          toggle={toggle}
          go={go}
        />
      )
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          {head}
          {open && i.items.map(one)}
        </box>
      )
    }
    if (i.k === 'group') {
      // back-to-back steps (collapse), one line as a thread: count, kinds, failures, +/-; open, its steps on a │ line
      const h = foldHead(i.steps, i.texts),
        stat = h.add || h.del ? ` +${h.add} −${h.del}` : ''
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(own, open)}>
            <text
              fg={C.dim}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
            >
              {open ? '▾ ' : '▸ '}
              <span fg={C.text}>{h.count}</span>
              {`  ${h.kinds.map((k) => KIND[k]).join(' ')}`}
              {h.failed > 0 && <span fg={C.err}>{`  ${h.failed} ✕`}</span>}
            </text>
            {stat && (
              <text
                fg={C.dim}
                wrapMode="none"
                flexShrink={0}
              >
                {stat}
              </text>
            )}
          </Click>
          <GroupBody
            group={i}
            open={open}
            opens={opens}
            expand={() => toggle?.(own, open)}
            syntax={syntax}
            width={width - 2}
            toggle={toggle}
            turn={turn}
            go={go}
          />
        </box>
      )
    }
    if (i.k === 'tool') {
      const c = i.call,
        asking = !!i.ask && !i.decision, // a call awaiting its approval shows as one
        ok = !asking && !i.result?.isError
      const line = lineAsk(i)
      if (line) {
        const o = i.reply ? undefined : ask,
          human = o?.to === 'human' && !o.product
        // answered by the product: it was the human's question (the product answers no other), the product on the answer
        return (
          <LineQuestion
            to={o?.to ?? (i.reply ? (i.reply.product ? 'human' : i.reply.by) : line.to)}
            question={line.question}
            options={line.options}
            unanswered={o?.unanswered}
            product={o?.product}
            live={!!o && !o.answered}
            prompt={human && !o.answered}
            sent={human && !!o.answered}
            reply={i.reply}
          />
        )
      }
      const verdict = asking ? undefined : verdictCall(i)
      if (verdict)
        return (
          <Verdict
            criteria={verdict.criteria}
            notes={verdict.notes}
          />
        )
      const said = c && ok ? i.said : undefined
      if (c && said) {
        const a = said.to?.author
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.accentText}>
              ↗ # {t(said.reply ? 'say.reply' : 'say.board')}
              {a && ` · ${who(a)}`}
              {said.tags.map((x, j) => (
                <span key={j}>
                  {' '}
                  {x.kind === 'ticket' ? (
                    <TicketText s={`#${x.ref}`} />
                  ) : x.kind === 'chat' ? (
                    `@${chatNear(c.session, x.ref)?.title ?? x.ref}`
                  ) : (
                    '@human'
                  )}
                </span>
              ))}
              <span fg={C.dim}> {fmtTime(c.ts)}</span>
            </text>
            {said.to && (
              <text
                fg={C.dim}
                wrapMode="none"
              >
                {cut(`  ⎿  ${quoteOf(said.to)}`, width)}
              </text>
            )}
            <Gutter
              g={said.to ? '     ' : '  ⎿  '}
              fg={C.dim}
            >
              <text fg={C.text}>
                <TicketText s={said.text} />
              </text>
            </Gutter>
          </box>
        )
      }
      const told = c && ok ? i.told : undefined
      const state = told && disputeState(told, item)
      if (c && told)
        return (
          <Click
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
            click={(m) => m.button === MouseButton.LEFT && told.more && toggle?.(own)}
          >
            <text fg={C.accentText}>
              ↗ ⚡ {t('fsay.to')} · {told.label}
              {told.key && (
                <>
                  {' '}
                  <TicketText s={told.key} />
                </>
              )}
              {state && <span fg={state === 'waits' ? C.warn : C.dim}> {t(`fsay.${state}`)}</span>}
              <span fg={C.dim}> {fmtTime(c.ts)}</span>
            </text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <box
                flexDirection="column"
                flexShrink={0}
              >
                {told.title && (
                  <text fg={C.text}>
                    <b>
                      <TicketText s={told.title} />
                    </b>
                  </text>
                )}
                {(open || told.lines.length > 0) && (
                  <text fg={C.dim}>
                    <TicketText s={open ? told.text.trim() : told.lines.join('\n')} />
                  </text>
                )}
                {told.more && !open && <text fg={C.dim}>▸ {tn('fsay.chars', told.text.length)}</text>}
              </box>
            </Gutter>
          </Click>
        )
      const plan = planItem(i)
      if (plan) {
        // a block with an accent rule; answered, its head alone (▸) until opened
        const d = i.decision,
          to = i.ans?.to,
          far = i.ans?.host, // a copy on that host
          runs = to && (far ? sessionOf(key(far, to)) : chatNear(i.call ? i.call.session : i.ask.session, to)),
          shut = !!d && !open
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <Click click={(m) => m.button === MouseButton.LEFT && !!d && toggle?.(own)}>
              <text
                fg={!d ? C.accentText : C.dim}
                wrapMode="none"
              >
                {d && (shut ? '▸ ' : '▾ ')}
                <b>{cut(planHead(plan, i.ans), width - 4)}</b>
              </text>
            </Click>
            {to && (
              <text
                fg={C.dim}
                wrapMode="none"
              >
                {'  '}
                {t('ap.planRunBy')} <span fg={C.accentText}>{(runs && runs.title) || to}</span>
                {far && ` · ${far}`}
                {runs && ` · ${t(`status.${runs.status}`)}`}
              </text>
            )}
            {i.ans?.message && <text fg={C.dim}>{`  «${i.ans.message}»`}</text>}
            {!shut && (
              <box
                border={['left']}
                borderColor={d === 'deny' && !to ? C.dim : C.accent}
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
      if (pending && i.ask && asking) return <Approval e={i.ask} />
      // the approval's answer, on its call's row: a refusal only (steps.ts denied)
      const decided = denied(i.decision) && (
        <text fg={C.err}>
          {'  ⎿  '}
          {(i.ans && answeredBy(i.ans)) ?? t(`decision.${i.decision}`)}
          {i.ans?.by && i.ans.message ? ` · ${i.ans.message}` : ''}
        </text>
      )
      if (!c)
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.dim}>
              {MARK_LOOK.input.glyph} {t('ev.approval')}: {toolLabel(i.ask.tool)} {summary(i.ask.input)}
            </text>
            {decided}
          </box>
        )
      const e = c,
        r = i.result,
        arg = toolArg(e.name, e.input),
        runs = callRuns(r, !!turn, false, bg)
      const kids = i.sub ?? [],
        agent = kids.length > 0 || isAgentTool(e.name),
        calls = kids.flatMap((k) => (k.k === 'tool' && k.call ? [k.call] : []))
      const now = agentNow(i.step, calls.at(-1)),
        uses = agentUses(calls.length, i.step),
        whom = agent ? agentWho(e.input) : undefined
      const activity =
        agent
        && `${tn('count.toolUses', uses)}${runs || !r ? ` · ${t(runs ? 'ev.running' : 'chat.interrupted')}` : ''}${runs && now ? ` · ${now}` : ''}`
      if (compact && agent) {
        const label = [whom, arg].filter(Boolean).join(' · ')
        return (
          <text
            fg={r?.isError ? C.err : C.dim}
            wrapMode="none"
          >
            {cut(`${r?.isError ? '✕' : KIND.agent} ${t('step.agent')}(${label}) · ${activity}`, width)}
          </text>
        )
      }
      const shell = !agent && stepOf(e).kind === 'shell'
      if (!open && !agent) {
        const s = stepOf(e, r, e.ts, compact ? undefined : runs && !asking),
          ch = s.change,
          l = stepLook(s, runs, asking)
        const end = shell && r && s.ms !== undefined ? ` ${runEnd(s.ms, !s.isError, exitCode(r.output))}` : ''
        // a command's end mark whole first, then room for the target (a third of the row at most); a failure's reason
        // gets up to half of what is left (cut, or gone if nothing fits), and the title the rest, 45% of the row at most
        const why = failReason(s.error, end && r ? exitCode(r.output) : undefined)
        const room = width - 2,
          keep = Math.min(s.preview ? s.preview.length + 2 : 0, Math.floor(room / 3)),
          free = room - keep - end.length,
          wr = why ? Math.min(Math.floor(width / 2) - end.length, Math.floor(free / 2)) - (end ? 3 : 1) : 0
        const read = r ? readNote(s, r.output, s.isError || denied(i.decision)) : ''
        const right =
          why && wr > 0
            ? ` ${cut(why, wr)}${end && ` ·${end}`}`
            : end
              || (ch
                ? ` +${ch.add} −${ch.del}`
                : read
                  ? ` ${read}`
                  : shell && runs
                    ? ' ⠋ 0:00:00'
                    : l.state === 'cut'
                      ? ` ${t('chat.interrupted')}`
                      : '')
        const rw = end || why ? right.length : Math.min(right.length, Math.floor(width / 3)),
          title = cut(s.title, Math.min(room - keep - rw, Math.floor(width * 0.45)))
        const head = (
          <>
            <text
              fg={s.isError ? C.err : C.text}
              wrapMode="none"
              flexShrink={0}
            >
              <StepMark
                l={l}
                own={l.glyph ?? KIND[l.kind]}
              />{' '}
              <b>{title}</b>
            </text>
            <text
              fg={C.dim}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
            >
              <TicketText s={cut(`  ${s.preview}`, Math.max(0, width - 2 - title.length - rw))} />
            </text>
            {runs ? (
              <RunAge from={e.ts} />
            ) : (
              right && (
                <text
                  fg={s.isError ? C.err : C.dim}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {ch ? right : cut(right, rw)}
                </text>
              )
            )}
          </>
        )
        if (compact)
          return (
            <box
              flexDirection="row"
              flexShrink={0}
            >
              {head}
            </box>
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(own)}>{head}</Click>
            {decided}
            {runs && <Live tail={live} />}
          </box>
        )
      }
      const out = r ? report(r.output).trimEnd() : ''
      const last = kids.findLast((k) => k.k === 'text'),
        dup = agent && open && !r?.isError && saidBySub(last?.k === 'text' ? last.e.text : undefined, out)
      const st = agent ? undefined : stepOf(e, r, undefined, runs && !asking) // the closed row's title, open too
      const ch = (r && st?.change) || null
      const duck = !ch ? st : undefined
      const name = st ? st.title : t('step.agent'),
        what = ch && st ? st.preview || changeAt(ch) : duck?.glyph ? duck.preview : arg,
        room = width - 2 - name.length,
        l = stepLook({ kind: agent ? 'agent' : 'tool', isError: !!r?.isError, done: !!r }, runs, asking)
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(own)}>
            <text
              fg={C.text}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
            >
              <StepMark
                l={l}
                own="●"
              />{' '}
              <b>{cut(name, width - 2)}</b>
              {whom ? (
                <>
                  {cut('(', room)}
                  <span fg={C.text}>{cut(whom, room - 1)}</span>
                  {cut(` · ${what})`, room - 1 - whom.length)}
                </>
              ) : (
                cut(!what ? '' : duck?.glyph ? ` ${what}` : `(${what})`, room)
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
                runs && <RunAge from={e.ts} />
              ))}
            {/* a closed agent's ⎿ line says it; open, its head */}
            {(l.state === 'cut' || l.state === 'run') && (!agent ? l.state === 'cut' : open) && (
              <text
                fg={C.dim}
                wrapMode="none"
                flexShrink={0}
              >
                {` ${t(l.state === 'cut' ? 'chat.interrupted' : 'ev.running')}`}
              </text>
            )}
          </Click>
          {decided}
          {runs && <Live tail={live} />}
          {agent
            && (open ? (
              <box
                flexDirection="column"
                paddingLeft={2}
                flexShrink={0}
              >
                {kids.map((k) => (
                  <Entry
                    lang={locale()}
                    key={k.seq}
                    i={k}
                    pending={false}
                    turn={turn || bg} // a sub-agent still running: its steps are live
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
                {cut(`  ⎿  ${activity}`, width)}
              </text>
            ))}
          {agent && open && !r && sub && (
            <box
              flexDirection="column"
              paddingLeft={2}
              flexShrink={0}
            >
              <LiveBlocks
                blocks={sub}
                width={width - 2}
                sub
              />
            </box>
          )}
          {r
            && !dup
            && (open || !agent || !quietOut(r)) && ( // a closed agent's success: its result once open
              <Gutter
                g="  ⎿  "
                fg={r.isError ? C.err : C.dim}
                top={open && kids.length ? 1 : 0}
              >
                {ch ? (
                  <Diff
                    ch={ch}
                    open={open === true}
                  />
                ) : open && agent && !r.isError ? (
                  <Md
                    text={out}
                    syntax={syntax}
                  />
                ) : open ? (
                  <text fg={r.isError ? C.err : C.dim}>{out || t('panel.noOutput')}</text>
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
    if (i.k === 'done') {
      // a background agent's end, else one whose call is not in the log
      const e = i.e,
        call = i.call
      if (!call)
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
      const out = report(e.output).trim()
      if (bgEnd(call)) {
        const s = doneStep(call, e)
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
              <StepMark
                l={stepLook(s, false, false)}
                own={s.glyph!}
              />{' '}
              <b fg={C.text}>{s.title}</b> <span fg={C.dim}>{cut(s.preview, width - 3 - s.title.length)}</span>
            </text>
            {(open || s.error) && (
              <Gutter
                g="  ⎿  "
                fg={e.isError ? C.err : C.dim}
              >
                {open ? (
                  <Md
                    text={out}
                    syntax={syntax}
                  />
                ) : (
                  <text fg={C.err}>{s.error}</text>
                )}
              </Gutter>
            )}
          </box>
        )
      }
      const title = doneTitle(call.name),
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
            <StepMark
              l={stepLook({ kind: 'agent', isError: e.isError, done: true }, false, false)}
              own="●"
            />{' '}
            <b fg={C.text}>{title}</b> {lead}"{cut(summary(call.input), width - 5 - title.length - lead.length)}"
          </text>
          <Gutter
            g="  ⎿  "
            fg={e.isError ? C.err : C.dim}
          >
            {open ? (
              <Md
                text={out}
                syntax={syntax}
              />
            ) : (
              <FirstLine
                out={out}
                fg={e.isError ? C.err : C.dim}
              />
            )}
          </Gutter>
        </box>
      )
    }
    const e = i.e
    switch (e.type) {
      case 'user': {
        // a plan mirror's split (transcript.ts): the plan in its block, the human's words after it a bubble
        const plan = e.planFrom && i.k === 'user' ? (i.plan ?? { text: e.text }) : undefined
        const said = plan ? (plan.comment ?? '') : e.text
        const parts = e.context ? ctxParts(e.context) : undefined
        if (e.origin && !plan)
          return (
            <From
              e={e}
              o={e.origin}
              open={open === true}
              width={width}
              toggle={toggle}
              go={go}
            />
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            {e.native && <text fg={C.dim}>{t('fork.native', { agent: AGENT_NAME[e.native] })}</text>}
            {parts
              // the context a fork's first message took to its agent, then its tags' snapshots: a line each a click
              // opens
              && (
                [
                  [parts.head, t('handoff.ctx'), ctxKey(i), ctxOpen],
                  [parts.refs, t('mention.ctx'), refsKey(i), refsOpen],
                ] as const
              ).map(([text, label, key, shown]) =>
                text ? (
                  <Click
                    key={key}
                    click={(m) => m.button === MouseButton.LEFT && toggle?.(key)}
                  >
                    <box flexDirection="column">
                      <text
                        fg={C.dim}
                        wrapMode="none"
                      >
                        {`${shown ? '▾' : '▸'} ${label} · ${ctxSize(text)}`}
                      </text>
                      {shown && (
                        <box
                          border={['left']}
                          borderColor={C.dim}
                          paddingLeft={1}
                          flexShrink={0}
                        >
                          <text fg={C.dim}>{text}</text>
                        </box>
                      )}
                    </box>
                  </Click>
                ) : null,
              )}
            {plan && e.planFrom && (
              // the mirror of the source's handed-off plan: folded to its head until opened; a copy's source on
              // another host by the title it had then
              <box flexDirection="column">
                <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(planKey(i))}>
                  <text
                    fg={C.dim}
                    wrapMode="none"
                  >
                    {planOpen ? '▾ ' : '▸ '}
                    <b>
                      {cut(
                        `${t('ap.planFrom')} «${plan.title || chatNear(e.session, e.planFrom)?.title || e.planFrom}»`,
                        width - 4,
                      )}
                    </b>
                  </text>
                </Click>
                {planOpen && (
                  <box
                    border={['left']}
                    borderColor={C.accent}
                    paddingLeft={1}
                    flexShrink={0}
                  >
                    <Md
                      text={plan.text}
                      syntax={syntax}
                    />
                  </box>
                )}
              </box>
            )}
            {(said || (!e.context && !plan)) && (
              <box
                backgroundColor={C.userBg}
                flexShrink={0}
              >
                {/* quotes from the transcript (client/quotes.ts): a dim line each, its first; a long paste a line a click
                  opens */}
                <box flexDirection="column">
                  {msgSegs(said).map((x, i) =>
                    typeof x === 'string' ? (
                      <text
                        key={i}
                        fg={C.bright}
                      >
                        {i ? '  ' : '❯ '}
                        <RefText
                          s={x}
                          session={e.session}
                        />
                      </text>
                    ) : x.kind === 'paste' ? (
                      <Click
                        key={i}
                        click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}
                      >
                        <box flexDirection="column">
                          <text
                            fg={C.dim}
                            wrapMode="none"
                          >
                            {`${i ? '  ' : '❯ '}⎿  ${tn('count.pasted', x.text.split('\n').length)}${open ? ' ▾' : ' ▸'}`}
                          </text>
                          {open && (
                            <box
                              border={['left']}
                              borderColor={C.dim}
                              paddingLeft={1}
                              flexShrink={0}
                            >
                              <text fg={C.bright}>{x.text}</text>
                            </box>
                          )}
                        </box>
                      </Click>
                    ) : (
                      <text
                        key={i}
                        fg={C.dim}
                        wrapMode="none"
                      >
                        {cut(
                          `${i ? '  ' : '❯ '}⎿  ${x.kind === 'comment' ? `${commentAt(x)} ` : ''}${x.text.split('\n').find((l) => l.trim()) ?? x.text}`,
                          width - 2,
                        )}
                      </text>
                    ),
                  )}
                </box>
              </box>
            )}
            {e.images?.map((x) => (
              <text
                key={x.id}
                fg={C.dim}
              >
                {'  '}
                {t('attach.sent', { name: x.name ?? imgExt(x.mime), size: kb(x.bytes) })}
              </text>
            ))}
            {e.files?.map((x) => (
              <text
                key={x.id}
                fg={C.dim}
              >
                {'  '}
                {t('attach.fileSent', { name: x.name, size: kb(x.bytes) })}
              </text>
            ))}
          </box>
        )
      }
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
            click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}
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
      case 'shell': {
        // ! command, then its output (dim, the first SHELL lines unless open) and a failed exit
        const end = i.k === 'shell' ? i.end : undefined,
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
                <StepMark
                  l={stepLook({ kind: 'shell', isError: bad, done: !!end }, !end, false)}
                  own="!"
                />{' '}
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
      case 'question': {
        // a block with a rule, as a plan's: each question under its header chip, then its answer; its options are in the prompt
        const a = i.k === 'q' ? i.end : undefined,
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
                `✕ ${t(a.by === 'agent' ? 'perm.withdrawn' : 'q.declined')}`
              ) : a ? (
                `✓ ${t('q.answered')}`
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
      case 'notice': {
        const l = noticeLine(e)
        return (
          <text fg={e.kind === 'warning' ? C.warn : C.dim}>
            {'  '}
            {l.glyph} {l.text}
          </text>
        )
      }
      case 'usage_limit':
        return (
          <box
            flexDirection="column"
            flexShrink={0}
          >
            <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}>
              <text fg={C.warn}>
                {open ? '▾ ' : '▸ '}
                {t('usageLimit.reached')}
              </text>
            </Click>
            {open && <text fg={C.dim}>{e.message}</text>}
          </box>
        )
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
            ↪ {t('handoff.to', { title: chatNear(e.session, e.to)?.title || e.to, agent: AGENT_NAME[e.agent] })}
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
      case 'artifact':
        if (!arts) return null // the Labs' artifacts off: no line
        return (
          <text
            marginTop={1}
            wrapMode="none"
          >
            <span fg={C.accentText}>{e.doc ? '↗' : '▤'}</span> {t(e.doc ? 'chat.artifactDoc' : 'chat.artifact')}{' '}
            <b>{artName(e)}</b> <span fg={C.dim}>{e.doc ? e.path : `${e.path}${e.url ? ` · ${e.url}` : ''}`}</span>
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
        if (i.k === 'todos' && i.fold)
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
            ↪{' '}
            {e.fromHost
              ? t('fork.fromHost', { title: e.title ?? e.from, host: e.fromHost })
              : t('fork.from', { title: chatNear(e.session, e.from)?.title || e.from })}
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
        if (!pending) {
          const end = i.k === 'msg' ? i.end : undefined // its resolution (a discard: a delivered one is not shown)
          return (
            <box
              flexDirection="column"
              marginTop={1}
              flexShrink={0}
            >
              <text fg={C.dim}>✉ {msgHead(e)}</text>
              {end && (
                <text fg={C.dim}>
                  {'  ⎿  '}
                  {msgState(end).text}
                </text>
              )}
            </box>
          )
        }
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.accentText}>✉ {msgHead(e)}</text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <text fg={C.dim}>
                <TicketText s={e.text} />
              </text>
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
      case 'message_sent': {
        const said = msgState(i.k === 'msg' ? i.end : undefined)
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.dim}>
              ↗ {t('msg.to')} {e.toTitle}
              <span fg={C[said.role]}>{` · ${said.text}`}</span>
            </text>
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <text fg={C.dim}>
                <TicketText s={e.text} />
              </text>
            </Gutter>
          </box>
        )
      }
    }
  },
  (a, b) =>
    Bun.deepEquals(a.i, b.i) // rebuilt for each events change (turnsOf): the same events, so the same entry
    && a.pending === b.pending
    && a.open === b.open
    && a.compact === b.compact
    && a.syntax === b.syntax
    && a.width === b.width
    && a.live === b.live
    && a.turn === b.turn
    && a.bg === b.bg
    && a.opens === b.opens
    && Bun.deepEquals(a.sub, b.sub) // a sub-agent's blocks being written
    && a.ctxOpen === b.ctxOpen
    && a.refsOpen === b.refsOpen
    && a.planOpen === b.planOpen
    && a.lang === b.lang,
)

// Under an entry, a line for each of its events with a part not shown (omittedIn); a click opens it (dump).
export const Omitted = ({ evs, dump }: { evs: SessionEvent[]; dump: (seq: number) => void }) =>
  evs.map((e) => (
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

// A turn's footer: its number, how long it took, when it ended, its model when it changed, its cost and changes.
// ms: its duration (client/transcript.ts duration).
export function TurnFoot({ e, ms, prev }: { e: Ev<'turn_end'>; ms: number; prev?: string }) {
  const f = turnFoot(e, ms, prev)
  const parts = [
    t('ev.turnDone', { n: e.turn }),
    f.took,
    f.at,
    f.model,
    f.cost,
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

// Under a running turn: a rippling glyph, the turn's verb and age, and a tip; mounted only while it runs, so it
// leaves the tick with it. No token count: the events carry none mid-turn.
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
