// oxlint-disable react/jsx-key -- cardText returns [icon, text] tuples, not rendered lists
// The ticket lane in a TUI chat (DD-41, client/tickets/lane.ts): the pin as an inverted line under the title, the task box
// first in the transcript, this run's events one line each, the plan line above the prompt. ^a answers the needs-you
// (items/lane-answer.ts laneAnswer).
import { MouseButton } from '@opentui/core'
import { useState, type ReactNode } from 'react'

import { currentTodo, TODO_GLYPH, todoCount } from '../client/chat/steps.ts'
import type { ChatRef, KindLine } from '../client/factory/kind-line.ts'
import { needText, type Shown, PIP_BOLD, PIP_GLYPH, PIP_ROLE, roundLine } from '../client/factory/lane.ts'
import { BLOCKED_GLYPH, CRITERION_LOOK } from '../client/look.ts'
import { type Card, type LaneData, taskScore, taskText } from '../client/tickets/lane.ts'
import { fmtTime } from '../client/time.ts'
import { t } from '../i18n/index.ts'
import type { SessionId, TodoItem } from '../protocol.ts'
import { Verdict } from './cards.tsx'
import { cut } from './keys.ts'
import { TicketText } from './transcript/text.tsx'
import { C, Click, TextLine } from './views.tsx'

// The pin's needs-you and its key (^a answers it, items/lane-answer.ts laneAnswer); null: none.
const needLine = (n: Shown | null | undefined) =>
  n && `${t('lane.needs', { what: needText(n) })}${n.kind === 'watch' || n.kind === 'push' ? '' : '  ^a'} `

// A line chat's kind line (client/factory/kind-line.ts) in its pin's place, a human chat's checkers above its pin: each chat
// named a click that opens it (a gone one plain). Narrow, its left part and the chat it names are cut: the state, the
// needs-you and the checkers stay whole.
export function KindRow({ line, open }: { line: KindLine; open: (id: SessionId) => void }) {
  const chat = (c: ChatRef, pre: string, shrink = 0) => (
    <Click
      key={c.id}
      flexShrink={shrink}
      click={() => c.gone || open(c.id)}
    >
      <text wrapMode="none">
        <span fg={C.dim}>{pre}</span>
        {c.gone ? (
          <span fg={C.dim}>{c.name}</span>
        ) : (
          <span fg={C.link}>
            <u>{c.name}</u>
          </span>
        )}
      </text>
    </Click>
  )
  const need = line.stale ? t('lane.stale') : needLine(line.need)
  return (
    <box
      flexDirection="row"
      flexShrink={0}
      height={1}
    >
      <text
        wrapMode="none"
        flexShrink={1}
      >
        {line.glyph && <span fg={C.accentText}>{`${line.glyph} ${line.label} `}</span>}
        {line.ticket && <TicketText s={line.ticket} />}
        {line.round && ` · ${line.round}`}
      </text>
      {line.of && chat(line.of, `${t('kind.checks')} `, 1)}
      {line.state && (
        <text
          wrapMode="none"
          flexShrink={0}
          fg={C[line.state.role]}
        >{`  ${line.state.text}`}</text>
      )}
      {need && (
        <text
          wrapMode="none"
          flexShrink={0}
          fg={C.accentText}
        >{`   ${need}`}</text>
      )}
      <box flexGrow={1} />
      {line.by.map((c, n) => chat(c, n ? ' · ' : `  ${t('check.by')} `))}
    </box>
  )
}

export function PinLine({ lane, width }: { lane: LaneData; width: number }) {
  const p = lane.pin,
    need = needLine(p.need)
  const left = ` ${p.key} ${cut(p.title, Math.max(8, width - 40 - (need?.length ?? 0)))}  `
  return (
    <TextLine
      bg={C.userBg}
      fg={C.bright}
    >
      <b>{left}</b>
      {p.pips?.map((x, n) => (
        <span
          key={n}
          fg={C[PIP_ROLE[x]]}
        >
          {PIP_BOLD[x] ? <b>{PIP_GLYPH[x]}</b> : PIP_GLYPH[x]}
        </span>
      ))}
      {p.criteria && <span fg={C.text}>{`  ${p.criteria.pass}/${p.criteria.n}`}</span>}
      {p.blockers.map((b) => (
        <span
          key={b}
          fg={C.err}
        >{`  ${BLOCKED_GLYPH}${b}`}</span>
      ))}
      {need && <span fg={C.accentText}>{`   ${need}`}</span>}
    </TextLine>
  )
}

const BODY_LINES = 12
// The text without its blank lines, up to BODY_LINES and "…".
const bodyLines = (text: string) => {
  const xs = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  return xs.length > BODY_LINES ? [...xs.slice(0, BODY_LINES), '…'] : xs
}
// A criterion's mark (look.ts CRITERION_LOOK).
const mark = (pass?: boolean) => {
  const m = CRITERION_LOOK[pass === undefined ? 'none' : pass ? 'pass' : 'fail']
  return <span fg={C[m.role]}>{m.glyph}</span>
}
// The chat's ticket: one line, its text and criteria on a click (or /expand).
export function TaskBox({
  lane,
  width,
  open,
  toggle,
}: {
  lane: LaneData
  width: number
  open: boolean
  toggle: () => void
}) {
  const k = lane.task!,
    score = taskScore(k) && ` · ${taskScore(k)}`
  const head = (
    <Click click={(m) => m.button === MouseButton.LEFT && toggle()}>
      <text
        fg={C.dim}
        wrapMode="none"
      >
        {open ? '▾ ' : '▸ '}
        <b fg={C.text}>{k.key}</b>
        {` ${cut(k.title, width - 3 - k.key.length - score.length)}${score}`}
      </text>
    </Click>
  )
  if (!open) return head
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      {head}
      <box
        border={['left']}
        borderColor={C.dim}
        flexDirection="column"
        flexShrink={0}
        paddingLeft={1}
      >
        <text fg={C.dim}>{t('lane.read', { at: fmtTime(k.read) })}</text>
        {/* the body's first lines (tickets' text: shown, never run); the criteria below are what is judged */}
        {bodyLines(taskText(k)).map((l, n) => (
          <text
            key={`b${n}`}
            wrapMode="none"
            fg={C.dim}
          >
            {cut(l, width - 4)}
          </text>
        ))}
        {k.criteria.map((c) => (
          <text
            key={c.text}
            wrapMode="none"
            fg={C.text}
          >
            {mark(c.pass)} {cut(c.text, width - 6)}
          </text>
        ))}
        {k.left.length > 0 && lane.item && (
          <text fg={C.dim}>{t('lane.left', { run: lane.item.run - 1, what: k.left.join('; ') })}</text>
        )}
      </box>
    </box>
  )
}

const cardText = (c: Card): [ReactNode, string] => {
  switch (c.k) {
    case 'check':
      return [<span fg={C.err}>✕</span>, `${t('lane.card.check')} · ${c.why}`]
    case 'reviewers': {
      const v = c.v,
        failed = v?.criteria.filter((x) => !x.pass).map((x) => x.text) ?? []
      return [
        mark(c.pass),
        [
          t('lane.card.reviewers'),
          v && t('lane.criteria', { pass: v.criteria.length - failed.length, n: v.criteria.length }),
          v?.sha?.slice(0, 7),
          !failed.length && c.why,
        ]
          .filter(Boolean)
          .join(' · '),
      ]
    }
    case 'parked':
      return [
        <span fg={C.accent}>▌</span>,
        c.paths ? `${t('lane.need.paths', { paths: c.paths })}` : `${t('lane.card.parked')} · ${c.why}`,
      ]
    case 'pr':
      return [<span fg={C.ok}>⇡</span>, `${t('lane.card.pr')}${c.url ? ` ${c.url}` : ''}`]
    case 'merged':
      return [<span fg={C.ok}>✓</span>, [t('lane.card.merged'), c.url, c.sha?.slice(0, 7)].filter(Boolean).join(' ')]
    case 'closed':
      return [<span fg={C.err}>✕</span>, [t('lane.card.closed'), c.url].filter(Boolean).join(' ')]
    case 'review': {
      const r = c.r,
        n = (s: string) => r.findings.filter((f) => f.status === s).length
      return [
        <span fg={r.verdict === 'approve' ? C.ok : r.verdict === 'changes' ? C.err : C.dim}>{`r${r.round}`}</span>,
        [
          t('lane.card.review', { round: r.round }),
          r.reviewer,
          r.sha?.slice(0, 7),
          r.changed && t('lane.review.changed', { prev: r.round - 1, n: r.changed.length }),
          t(`lane.verdict.${r.verdict}`),
          ...(['fixed', 'open', 'declined'] as const).flatMap((s) => (n(s) ? [`${n(s)} ${t(`lane.find.${s}`)}`] : [])),
        ]
          .filter(Boolean)
          .join(' · '),
      ]
    }
    case 'reviewing':
      return [<span fg={C.dim}>◐</span>, `${t('lane.card.reviewers')} ${roundLine(c)}`]
    default:
      return [<span fg={C.ok}>✓</span>, t(`lane.card.${c.k}`)]
  }
}
// One line, its text all a check or a park says; a click unfolds the rest:
// a failed review's verdict (views.tsx Verdict, as the reviewer's chat and /factory show it), a review round's
// findings and its line to the reviewer's conversation (open: the review's URL).
export const cardKey = (c: Card) => `${c.k}-${c.ts}${c.k === 'review' ? `-${c.r.round}-${c.r.reviewer}` : ''}`
const FIND_FG = { open: C.text, fixed: C.ok, declined: C.dim } as const
export function CardLine({ c, width, open }: { c: Card; width: number; open?: (url: string) => void }) {
  const [unfolded, setUnfolded] = useState(false)
  const [glyph, text] = cardText(c),
    at = Number.isFinite(c.ts) ? fmtTime(c.ts) : ''
  const v = c.k === 'reviewers' && !c.pass ? c.v : undefined
  const finds = c.k === 'review' ? c.r.findings : []
  const url = c.k === 'review' ? c.r.url : null
  const has = !!v || finds.length > 0 || !!url
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      <Click
        flexShrink={0}
        click={() => has && setUnfolded(!unfolded)}
      >
        <TextLine fg={C.text}>
          {glyph} {cut(text, width - at.length - 6)}
          {at && <span fg={C.dim}>{` ${at}`}</span>}
          {has && <span fg={C.dim}>{unfolded ? ' ▾' : ' ▸'}</span>}
        </TextLine>
      </Click>
      {unfolded && v && (
        <box
          paddingLeft={2}
          flexShrink={0}
        >
          <Verdict
            criteria={v.criteria}
            notes={v.notes}
          />
        </box>
      )}
      {unfolded
        && finds.map((f, n) => (
          <text
            key={`f${n}`}
            flexShrink={0}
            wrapMode="none"
            fg={C.dim}
          >
            {'  └ '}
            <span fg={FIND_FG[f.status]}>{t(`lane.find.${f.status}`)}</span>{' '}
            <span fg={C.text}>{`${f.path}${f.line !== null ? `:${f.line}` : ''}`}</span>{' '}
            <span fg={C.text}>{cut(f.text, Math.max(10, width - f.path.length - 20))}</span>
          </text>
        ))}
      {unfolded && url && (
        <Click
          flexShrink={0}
          click={() => open?.(url)}
        >
          <text fg={C.dim}>{`  ↗ ${t('lane.review.chat')}`}</text>
        </Click>
      )}
    </box>
  )
}

// plan ▰▰▰▱▱ 3/5 the item in progress
export function PlanLine({ items, width }: { items: TodoItem[]; width: number }) {
  const { done } = todoCount(items),
    now = currentTodo(items)
  const bar = '▰'.repeat(done) + '▱'.repeat(items.length - done)
  return (
    <TextLine fg={C.dim}>
      {cut(
        `${t('lane.plan')} ${bar.length > 20 ? '' : `${bar} `}${done}/${items.length}${now ? ` ${TODO_GLYPH[now.status]} ${now.text}` : ''}`,
        width,
      )}
    </TextLine>
  )
}
