import { type ReactNode } from 'react'

import {
  CRITERION_LOOK,
  DISPUTE_GLYPH,
  FACTORY_LOOK,
  FINDING_GLYPH,
  findingNote,
  MARK_LOOK,
  reviewMeta,
  reviewVerdict,
} from '../client/look.ts'
import {
  approvalQuestion,
  askChanges,
  askNetwork,
  askWhat,
  changeAt,
  ticketEditOf,
  type Change,
} from '../client/tools.ts'
import { t, tn } from '../i18n/index.ts'
import {
  type AskOption,
  type FactoryState,
  type Question,
  type Review,
  type ReviewRound,
  type SessionEvent,
  type TicketBefore,
} from '../protocol.ts'
import { optionLine } from './lane.ts'
import { C } from './views.tsx'

// An edit's or write's summary line, then its lines (numbered when known, -/+ on red/green): the first DIFF, all when open.
const DIFF = 10
export function Diff({ ch, open }: { ch: Change; open: boolean }): React.ReactNode {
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

// The chat's review: its latest round in full, the rounds before a line each (workspace.review_dismiss: the app's).
export function ReviewCard({ v }: { v: Review }) {
  const last = v.rounds.at(-1)
  if (!last) return null
  const verdict = reviewVerdict,
    meta = (r: ReviewRound) => reviewMeta(r, ' ')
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
            {FINDING_GLYPH[f.state]}{' '}
            <span fg={C.accentText}>
              {f.file}:{f.line}
            </span>{' '}
            {f.text}
            {` · ${f.state === 'open' ? f.id : findingNote(f)}`}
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
