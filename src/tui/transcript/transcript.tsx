// The chat transcript: its turns (turnsOf), Entry (one entry: thread, group, tool step; events go to
// transcript/event.tsx), the group body, a turn's foot and the notes under an entry. Shared parts:
// transcript/parts.tsx, transcript/text.tsx.

import { MouseButton, type SyntaxStyle } from '@opentui/core'
import { createContext, memo, useContext, type ReactNode } from 'react'

import { boardRuns } from '../../client/board/board.ts'
import { factoryNote, postNote } from '../../client/chat/note.ts'
import {
  agentNow,
  callRuns,
  agentUses,
  saidBySub,
  agentWho,
  deniedBy,
  denied,
  exitCode,
  failReason,
  quietOut,
  readNote,
  runEnd,
  stepOf,
} from '../../client/chat/steps.ts'
import { changeAt, toolArg, toolLabel } from '../../client/chat/tools.ts'
import {
  type Ev,
  type Group,
  type Item,
  type Thread,
  collapse,
  foldThreads,
  foldPreview,
  groupLine,
  groupTurns,
  lineAsk,
  openKey,
  type OpenKey,
  omittedIn,
  planItem,
  verdictCall,
} from '../../client/chat/transcript.ts'
import { summary } from '../../client/format.ts'
import { FROM_LOOK, MARK_LOOK, prevModels, stepLook, turnFoot } from '../../client/look.ts'
import { answeredBy } from '../../client/settings/rules-edit.ts'
import { isAgentTool, key, report, sessionOf } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import { locale, t, tn } from '../../i18n/index.ts'
import { type FactoryItem, type Session, type SessionEvent, type SessionId } from '../../protocol.ts'
import { LineQuestion, Verdict, Diff, Approval } from '../cards.tsx'
import { cut, width as cols } from '../keys.ts'
import { BotAnswer } from '../talk.tsx'
import { C, Click, TextLine } from '../views.tsx'
import { eventEntry } from './event.tsx'
import {
  chatNear,
  namedNear,
  Gutter,
  KIND,
  Live,
  LiveBlocks,
  NoteBlock,
  PlanBlock,
  FirstLine,
  RunAge,
  RunEndText,
  StepMark,
  type LiveBlock,
} from './parts.tsx'
import { Md, TicketText } from './text.tsx'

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
export const LineItem = createContext<Pick<FactoryItem, 'waits'> | undefined>(undefined)
// The Labs' artifacts, as App read them on the last prefs change: a context, so a memo'd entry follows a toggle.
export const ArtifactsLab = createContext(false)

// A transcript entry: an item of the shared model (client/chat/transcript.ts), a run of back-to-back steps (collapse), or a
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
  const preview = open ? undefined : foldPreview(group, !!rest.turn, (id) => !!x?.bg(id))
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
          {preview.tools.map((k) => (
            <box
              key={k.seq}
              flexDirection="column"
              flexShrink={0}
            >
              <Entry
                lang={locale()}
                i={k}
                pending={false}
                open={false}
                compact
                syntax={rest.syntax}
                width={rest.width}
                turn={rest.turn}
                live={x?.live(k.id)}
                bg={!!x?.bg(k.id)}
              />
            </box>
          ))}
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
    if (i.k === 'bot')
      return (
        <BotAnswer
          i={i}
          syntax={syntax}
        />
      )
    if (i.k === 'group') {
      // back-to-back steps (collapse), one line as a thread: what they did, failures, +/-; open, its steps on a │ line
      const h = groupLine(i, (id, from) => namedNear(from, id)?.title),
        stat = h.add || h.del ? ` +${h.add} −${h.del}` : '',
        bad = h.failed ? `  ${h.failed} ✕` : ''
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
              <span fg={C.text}>
                <TicketText s={cut(h.text, width - 2 - bad.length - stat.length)} />
              </span>
              {bad && <span fg={C.err}>{bad}</span>}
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
        const o = i.reply ? undefined : ask
        return (
          <LineQuestion
            question={line.question}
            options={line.options}
            live={!!o && o.by !== 'line'}
            prompt={o?.by === 'human'}
            sent={o?.by === 'line' && (o.led ? 'led' : 'sent')}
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
      const say =
        c && ok
          ? (i.told && factoryNote(i.told, item))
            || (i.said && postNote(i.said, (id) => namedNear(c.session, id)?.title))
          : undefined
      if (c && say)
        return (
          <NoteBlock
            n={say}
            ts={c.ts}
            open={!!open}
            width={width}
            toggle={() => toggle?.(own)}
            go={go}
          />
        )
      const plan = planItem(i)
      if (plan) {
        // answered, its head alone (▸) until opened
        const d = i.decision,
          to = i.ans?.to,
          far = i.ans?.host, // a copy on that host
          near = i.call ? i.call.session : i.ask.session,
          runs = to && (far ? sessionOf(key(far, to)) : chatNear(near, to))
        return (
          <PlanBlock
            top={1}
            plan={plan}
            ans={i.ans}
            open={!d || !!open}
            toggle={d ? () => toggle?.(own) : undefined}
            denied={d === 'deny' && !to}
            width={width}
            syntax={syntax}
            run={
              to && (
                <>
                  {t('ap.planRunBy')}{' '}
                  <span fg={C.accentText}>{(runs && runs.title) || (!far && namedNear(near, to)?.title) || to}</span>
                  {far && ` · ${far}`}
                  {runs && ` · ${t(`status.${runs.status}`)}`}
                </>
              )
            }
            say={i.ans?.message}
          />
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
        runs = callRuns(r, !!turn, { bg })
      const kids = i.sub ?? [],
        agent = kids.length > 0 || isAgentTool(e.name),
        calls = kids.flatMap((k) => (k.k === 'tool' && k.call ? [k.call] : []))
      const now = agentNow(i.step, calls.at(-1)),
        uses = agentUses(calls.length, i.step),
        whom = agent ? agentWho(e.input) : undefined
      const no = agent ? deniedBy(r) : undefined // duckdock's check denied its start
      const activity =
        agent
        && (no
          ? t('sub.denied')
          : `${tn('count.toolUses', uses)}${runs || !r ? ` · ${t(runs ? 'ev.running' : 'chat.interrupted')}` : ''}${runs && now ? ` · ${now}` : ''}`)
      if (compact && agent) {
        if (runs) {
          const label = `${KIND.agent} ${[whom ?? t('step.agent'), arg].filter(Boolean).join(' · ')}`,
            did = cut(now, Math.floor(width / 3))
          return (
            <box
              flexDirection="row"
              flexShrink={0}
            >
              <text
                fg={C.dim}
                wrapMode="none"
                flexGrow={1}
                flexShrink={1}
              >
                {cut(label, width - did.length - 12)}
              </text>
              <text
                fg={C.dim}
                wrapMode="none"
                flexShrink={0}
              >
                {did}
              </text>
              <RunAge from={e.ts} />
            </box>
          )
        }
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
        const end =
          shell && r && s.ms !== undefined
            ? ` ${runEnd(s.ms, !s.isError, exitCode(r.output))}${s.on ? ` · ${s.on}` : ''}`
            : ''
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
            <>
              <box
                flexDirection="row"
                flexShrink={0}
              >
                {head}
              </box>
              {shell && runs && !bg && (
                <Live
                  id={i.id}
                  tail={live}
                />
              )}
            </>
          )
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(own)}>{head}</Click>
            {decided}
            {runs && (
              <Live
                id={i.id}
                tail={live}
              />
            )}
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
          {runs && (
            <Live
              id={i.id}
              tail={live}
            />
          )}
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
                fg={no ? C.err : C.dim}
                wrapMode="none"
              >
                {cut(`  ⎿  ${activity}`, width)}
              </text>
            ))}
          {no && (
            <text
              fg={C.err}
              wrapMode="none"
            >
              {cut(`     ${no}`, width)}
            </text>
          )}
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
    return eventEntry({
      i,
      pending,
      open,
      live,
      syntax,
      width,
      toggle,
      go,
      ctxOpen,
      planOpen,
      arts,
    })
  },
  (a, b) =>
    !(a.i.k === 'switch' && a.i.e.type === 'model_switch') // its name is the host's list's, which loads later
    && Bun.deepEquals(a.i, b.i) // rebuilt for each events change (turnsOf): the same events, so the same entry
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
// ms: its duration (client/chat/transcript.ts duration).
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
          <TextLine
            key={i}
            fg={C.dim}
          >
            {i < DUCK.length ? pad : ''}
            {l}
            {i === 1 && <span fg={C.accent}>{'>'}</span>}
          </TextLine>
        ))}
      </box>
    </box>
  )
}
