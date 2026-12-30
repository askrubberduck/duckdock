// A bot's conversation inside the transcript: a task's row, the time over a turn, the first words; and a bot's answer in
// an ordinary chat.
import { type SyntaxStyle } from '@opentui/core'

import { type HelperRow, ideas } from '../client/bots/helpers.ts'
import { botName, didLine, talkTime, taskRow, type TaskState, wokenBy } from '../client/bots/talk.ts'
import { type Ev, type Item } from '../client/chat/transcript.ts'
import { key, sessionOf } from '../client/store.ts'
import { dayLine } from '../client/time.ts'
import { t } from '../i18n/index.ts'
import { sameDay } from '../lib/time.ts'
import { hasJob, type HelperOffer, type SessionId } from '../protocol.ts'
import { cut } from './keys.ts'
import { Gutter } from './transcript/parts.tsx'
import { Md } from './transcript/text.tsx'
import { type Shown } from './transcript/transcript.tsx'
import { C, Click, TextLine } from './views.tsx'

const GLYPH: Record<TaskState, [glyph: string, tone: 'accent' | 'warn' | 'ok' | 'err']> = {
  run: ['●', 'accent'],
  warn: ['!', 'warn'],
  ok: ['●', 'ok'],
  err: ['●', 'err'],
}
export function TaskLine({
  e,
  host,
  width,
  go,
}: {
  e: Ev<'message_sent'>
  host: string
  width: number
  go: (id: SessionId) => void
}) {
  const s = sessionOf(key(host, e.to)),
    { state, sub } = taskRow(host, s),
    [glyph, tone] = GLYPH[state]
  const title = cut(s?.title.trim() || e.toTitle, Math.max(8, Math.floor(width / 2)))
  return (
    <Click
      flexShrink={0}
      click={() => s && go(e.to)}
    >
      <TextLine>
        <span fg={C[tone]}>{`${glyph} `}</span>
        <span fg={C.text}>{title}</span>
        <span fg={C.dim}>{cut(`   ${sub}`, width - 2 - title.length)}</span>
      </TextLine>
    </Click>
  )
}
// Over a turn: its time, its day when the turn before it (was) is of another one, and what started it when the human
// did not.
export function TurnTime({
  ts,
  was,
  items,
  row,
}: {
  ts: number
  was?: number
  items: readonly Shown[]
  row: HelperRow
}) {
  const woke = items.find((i) => i.k === 'user' && i.e.automation),
    time = talkTime(ts, woke?.k === 'user' ? wokenBy(woke.e.text, row.state?.wakes ?? []) : undefined)
  return (
    <text
      fg={C.dim}
      marginTop={1}
      flexShrink={0}
    >
      {was !== undefined && sameDay(was, ts) ? time : `${dayLine(ts)}, ${time}`}
    </text>
  )
}
// The first words of a bot. A new one says what it could take on; the human answers in words.
export function Greeting({ row, offers }: { row: HelperRow; offers?: readonly HelperOffer[] }) {
  if (hasJob(row.x))
    return (
      <text
        fg={C.dim}
        flexShrink={0}
      >
        {t('helper.talkStart')}
      </text>
    )
  return (
    <box
      flexDirection="column"
      flexShrink={0}
    >
      <text>{t(!offers ? 'helper.offersWait' : offers.length ? 'helper.offersSeen' : 'helper.offersNone')}</text>
      {offers
        && ideas(offers).map((i) => (
          <text key={i.id}>
            {`· ${i.say}. `}
            <span fg={C.dim}>{i.note}</span>
          </text>
        ))}
    </box>
  )
}

// The human's @call of a bot in a chat, and its answer once it came. The chat's own agent does not read them.
export function BotAnswer({ i, syntax }: { i: Extract<Item, { k: 'bot' }>; syntax: SyntaxStyle }) {
  const { e, end } = i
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
        <text fg={C.bright}>{`❯ ${e.text}`}</text>
      </box>
      <Gutter
        g="● "
        fg={C.accent}
        top={1}
      >
        <box flexDirection="column">
          <text>
            <b>{botName(e)}</b>
            {e.helper && <span fg={C.dim}>{`  ${t('helper.bot')}`}</span>}
          </text>
          {!end ? (
            <text fg={C.dim}>{t('helper.answering')}</text>
          ) : end.failed ? (
            <text fg={C.err}>{end.text}</text>
          ) : (
            <Md
              text={end.text}
              syntax={syntax}
            />
          )}
          {end?.did && <text>{didLine(end.did)}</text>}
        </box>
      </Gutter>
    </box>
  )
}
