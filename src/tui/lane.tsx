// oxlint-disable react/jsx-key -- cardText returns [icon, text] tuples, not rendered lists
// The ticket lane in a TUI chat (DD-41, client/ticket-lane.ts): the pin as an inverted line under the title, the task box
// first in the transcript, this run's events one line each, the plan line above the prompt. ^a answers the needs-you
// (main.tsx laneAnswer).
import type { ReactNode } from 'react'

import { PIP_GLYPH, type Pip } from '../client/lane.ts'
import { CRITERION_LOOK, fmtTime } from '../client/look.ts'
import { TODO_GLYPH, todoCount } from '../client/steps.ts'
import { type Card, type LaneData, type Need, opens } from '../client/ticket-lane.ts'
import { t } from '../i18n/index.ts'
import type { TodoItem } from '../protocol.ts'
import { cut } from './keys.ts'
import { C, Click, Verdict } from './views.tsx'

const PIP_FG: Record<Pip, string> = { d: C.ok, c: C.accent, x: C.err, h: C.accent, '': C.dim }
export const needText = (n: Need) =>
  n.k === 'resolve'
    ? n.paths
      ? t('lane.need.paths', { paths: n.paths })
      : n.why || t('factory.state.waiting-human')
    : n.k === 'watch'
      ? n.note
      : n.k === 'dispute'
        ? t('lane.need.dispute', { id: n.criterion })
        : t(`lane.need.${n.k}`)

export function PinLine({ lane, width }: { lane: LaneData; width: number }) {
  const p = lane.pin,
    need =
      p.need
      && `${t('lane.needs', { what: needText(p.need) })}${p.need.k === 'watch' || p.need.k === 'busy' ? '' : '  ^a'} `
  const left = ` ${p.key} ${cut(p.title, Math.max(8, width - 40 - (need?.length ?? 0)))}  `
  return (
    <text
      height={1}
      flexShrink={0}
      wrapMode="none"
      bg={C.userBg}
      fg={C.bright}
    >
      <b>{left}</b>
      {p.pips?.map((x, n) => (
        <span
          key={n}
          fg={PIP_FG[x]}
        >
          {PIP_GLYPH[x]}
        </span>
      ))}
      {p.criteria && <span fg={C.text}>{`  ${p.criteria.pass}/${p.criteria.n}`}</span>}
      {p.blockers.map((b) => (
        <span
          key={b}
          fg={C.err}
        >{`  ⛔${b}`}</span>
      ))}
      {need && <span fg={C.accentText}>{`   ${need}`}</span>}
    </text>
  )
}

const BODY_LINES = 3
// The body less its acceptance-criteria section (shown as the criteria), blank lines out, up to BODY_LINES and "…".
const bodyLines = (body: string) => {
  const ls = body.split('\n'),
    at = ls.findIndex((l) => /^\s*(#+\s*)?acceptance criteria\s*:?\s*$/i.test(l))
  const xs = (at < 0 ? ls : ls.slice(0, at)).map((l) => l.trim()).filter(Boolean)
  return xs.length > BODY_LINES ? [...xs.slice(0, BODY_LINES), '…'] : xs
}
// A criterion's mark (look.ts CRITERION_LOOK); none yet: ○.
const mark = (pass?: boolean) => {
  const m = pass === undefined ? undefined : CRITERION_LOOK[pass ? 'pass' : 'fail']
  return <span fg={m ? C[m.role] : C.dim}>{m?.glyph ?? '○'}</span>
}
export function TaskBox({ lane, width }: { lane: LaneData; width: number }) {
  const k = lane.task!
  return (
    <box
      border
      borderColor={C.dim}
      title={cut(`${t('lane.task')} · ${t('lane.read', { key: k.key, at: fmtTime(k.read) })}`, width - 4)}
      flexDirection="column"
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
    >
      <text
        fg={C.bright}
        wrapMode="none"
      >
        <b>{cut(k.title, width - 4)}</b>
      </text>
      {/* the body's first lines (tickets' text: shown, never run); the criteria below are what is judged */}
      {bodyLines(k.body).map((l, n) => (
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
  )
}

const cardText = (c: Card): [ReactNode, string] => {
  switch (c.k) {
    case 'check':
      return [<span fg={C.err}>✗</span>, `${t('lane.card.check')} · ${c.why}`]
    case 'inspect': {
      const v = c.v,
        failed = v?.criteria.filter((x) => !x.pass).map((x) => x.text) ?? []
      return [
        mark(c.pass),
        [
          t('lane.card.inspect'),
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
      return [<span fg={C.accent}>⇡</span>, `${t('lane.card.pr')}${c.url ? ` ${c.url}` : ''}`]
    case 'merged':
      return [<span fg={C.ok}>✓</span>, [t('lane.card.merged'), c.url, c.sha?.slice(0, 7)].filter(Boolean).join(' ')]
    case 'closed':
      return [<span fg={C.err}>✗</span>, [t('lane.card.closed'), c.url].filter(Boolean).join(' ')]
    case 'review': {
      const r = c.r,
        n = (s: string) => r.findings.filter((f) => f.status === s).length
      return [
        <span fg={r.verdict === 'approve' ? C.ok : r.verdict === 'changes' ? C.err : C.accent}>{`r${r.round}`}</span>,
        [
          t('lane.card.review', { round: r.round }),
          r.reviewer,
          r.sha?.slice(0, 7),
          r.changed && t('lane.review.changed', { prev: r.round - 1, n: r.changed.length }),
          t(`lane.verdict.${r.verdict}`),
          ...(['fixed', 'open', 'declined'] as const).flatMap((s) => (n(s) ? [`${n(s)} ${t(`lane.find.${s}`)}`] : [])),
          r.url && `↗ ${t('lane.review.chat')}`,
        ]
          .filter(Boolean)
          .join(' · '),
      ]
    }
    default:
      return [<span fg={C.ok}>✓</span>, t(`lane.card.${c.k}`)]
  }
}
// One line; a failed inspection or a review round's open finding opens it: its verdict (views.tsx Verdict, as the
// inspector's chat and /factory show it) or each finding under it (lane.ts opens). A click on a
// review round opens the reviewer's conversation (open: the review's URL).
const FIND_FG = { open: C.accentText, fixed: C.ok, declined: C.dim } as const
export function CardLine({ c, width, open }: { c: Card; width: number; open?: (url: string) => void }) {
  const [glyph, text] = cardText(c),
    at = fmtTime(c.ts)
  const v = c.k === 'inspect' && !c.pass ? c.v : undefined
  const finds = c.k === 'review' && opens(c) ? c.r.findings : []
  const url = c.k === 'review' ? c.r.url : null
  return (
    <Click
      flexDirection="column"
      flexShrink={0}
      click={() => url && open?.(url)}
    >
      <text
        height={1}
        flexShrink={0}
        wrapMode="none"
        fg={C.text}
      >
        {glyph} {cut(text, width - at.length - 4)}
        <span fg={C.dim}>{` ${at}`}</span>
      </text>
      {v && (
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
      {finds.map((f, n) => (
        <text
          key={`f${n}`}
          flexShrink={0}
          wrapMode="none"
          fg={C.dim}
        >
          {'  └ '}
          <span fg={FIND_FG[f.status]}>{t(`lane.find.${f.status}`)}</span>{' '}
          <span fg={C.accentText}>{`${f.path}${f.line !== null ? `:${f.line}` : ''}`}</span>{' '}
          <span fg={C.text}>{cut(f.text, Math.max(10, width - f.path.length - 20))}</span>
        </text>
      ))}
    </Click>
  )
}

// plan ▰▰▰▱▱ 3/5 the item in progress
export function PlanLine({ items, width }: { items: TodoItem[]; width: number }) {
  const { done } = todoCount(items),
    now = items.find((x) => x.status === 'active') ?? items.find((x) => x.status === 'pending')
  const bar = '▰'.repeat(done) + '▱'.repeat(items.length - done)
  return (
    <text
      height={1}
      flexShrink={0}
      wrapMode="none"
      fg={C.dim}
    >
      {cut(
        `${t('lane.plan')} ${bar.length > 20 ? '' : `${bar} `}${done}/${items.length}${now ? ` ${TODO_GLYPH[now.status]} ${now.text}` : ''}`,
        width,
      )}
    </text>
  )
}
