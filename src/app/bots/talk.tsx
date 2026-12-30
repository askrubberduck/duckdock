/** @jsxImportSource react */
// A bot's conversation inside the transcript: what the rows read of the bot (Talk), a task's row, the time lines, the
// first words; and a bot's answer in an ordinary chat. The page around it is bots/page.tsx.
import { createContext, type ReactNode, useContext } from 'react'

import type { HelperRow } from '../../client/bots/helpers.ts'
import { botName, dayLine, didLine, talkTime, taskRow, wokenBy } from '../../client/bots/talk.ts'
import type { Ev, Item } from '../../client/chat/transcript.ts'
import { timer } from '../../client/format.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { hasJob, type Session } from '../../protocol.ts'
import { Markdown } from '../chat/markdown.tsx'
import { useRow } from '../hooks/use-slice.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import { Icon } from '../ui/icons.tsx'

// cards: what waits for the human there, under the transcript.
type TalkOf = { row: HelperRow; open: (s: Session) => void; cards: ReactNode }
export const Talk = createContext<TalkOf | undefined>(undefined) // none: an ordinary chat

export function TaskRow({ e }: { e: Ev<'message_sent'> }) {
  const talk = useContext(Talk)!,
    { host } = talk.row,
    s = useRow(key(host, e.to))
  const { state: at, sub } = taskRow(host, s)
  return (
    <button
      type="button"
      className="task-row"
      disabled={!s}
      onClick={() => s && talk.open(s)}
    >
      <span className={`dot ${at}`} />
      <span className="grow vstack">
        <span className="trunc">{s?.title.trim() || e.toTitle}</span>
        <span className="xs muted trunc">{sub}</span>
      </span>
      <span className="xs muted">
        {at === 'run' ? <Elapsed from={e.ts} /> : s?.activeAt && s.activeAt > e.ts ? timer(s.activeAt - e.ts) : ''}
      </span>
      {s && <Icon name="chevronRight" />}
    </button>
  )
}

export const DayLine = ({ ts }: { ts: number }) => <div className="day-line xs muted">{dayLine(ts)}</div>

// Over the bot's first words of a turn: the time, and what started the turn when the human did not.
export function TurnTime({ ts, items }: { ts: number; items: readonly Item[] }) {
  const { state: own } = useContext(Talk)!.row,
    woke = items.find((i) => i.k === 'user' && i.e.automation)
  return (
    <div className="xs muted">
      {talkTime(ts, woke?.k === 'user' ? wokenBy(woke.e.text, own?.wakes ?? []) : undefined)}
    </div>
  )
}
export function Greeting() {
  const { x } = useContext(Talk)!.row
  return <p className={hasJob(x) ? 'muted' : ''}>{t(hasJob(x) ? 'helper.talkStart' : 'helper.greet')}</p>
}

// The human's @call of a bot in a chat, and its answer once it came. The chat's own agent does not read them.
export function BotAnswer({ i }: { i: Extract<Item, { k: 'bot' }> }) {
  const { e, end } = i
  const name = botName(e),
    tag = `@${name}`,
    at = e.text.toLowerCase().indexOf(tag.toLowerCase())
  return (
    <>
      <div className="user-wrap">
        <div className="user-msg">
          {at < 0 ? (
            e.text
          ) : (
            <>
              {e.text.slice(0, at)}
              <span className="mention me">{e.text.slice(at, at + tag.length)}</span>
              {e.text.slice(at + tag.length)}
            </>
          )}
        </div>
      </div>
      <div className="vstack gap-2">
        <div className="hstack gap-2 xs muted">
          <b className="ink">{name}</b>
          {e.helper && t('helper.bot')}
        </div>
        {!end ? (
          <span className="muted">{t('helper.answering')}</span>
        ) : end.failed ? (
          <p className="err">{end.text}</p>
        ) : (
          <Markdown text={end.text} />
        )}
        {end?.did && <p>{didLine(end.did)}</p>}
      </div>
    </>
  )
}
