/** @jsxImportSource react */
// A bot's conversation inside the transcript: what the rows read of the bot (Talk), a task's row, the time lines, the
// first words; and a bot's answer in an ordinary chat. The page around it is bots/page.tsx.
import { createContext, type ReactNode, useContext, useState } from 'react'

import { type HelperRow, ideas, useOffers } from '../../client/bots/helpers.ts'
import { botName, dayLine, didLine, talkTime, taskRow, wokenBy } from '../../client/bots/talk.ts'
import type { Ev, Item } from '../../client/chat/transcript.ts'
import { timer } from '../../client/format.ts'
import { run } from '../../client/notices.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { hasJob, type Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Markdown } from '../chat/markdown.tsx'
import { useRow } from '../hooks/use-slice.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import { Icon } from '../ui/icons.tsx'

// cards: what waits for the human there, under the transcript.
type TalkOf = { client: WsClient; row: HelperRow; open: (s: Session) => void; cards: ReactNode }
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
const FEW = 3 // of what a new bot could take on, the rest behind "More examples"
// The first words of a bot. A new one offers what it could take on: a click says it for the human.
export function Greeting() {
  const { client, row } = useContext(Talk)!,
    offers = useOffers(client.call, row),
    [all, setAll] = useState(false),
    [said, setSaid] = useState(false)
  if (hasJob(row.x)) return <p className="muted">{t('helper.talkStart')}</p>
  if (!offers)
    return (
      <p
        className="muted"
        role="status"
      >
        {t('helper.offersWait')}
      </p>
    )
  const say = (text: string) => {
    setSaid(true)
    void run(
      client
        .call(row.host, 'session.send', { session: row.talk!.id, text, rid: crypto.randomUUID() })
        .catch((e) => (setSaid(false), Promise.reject(e))),
    )
  }
  return (
    <>
      <p>{t(offers.length ? 'helper.offersSeen' : 'helper.offersNone')}</p>
      <div className="bot-ideas">
        {ideas(offers)
          .slice(0, all ? undefined : FEW)
          .map((i) => (
            <button
              key={i.id}
              type="button"
              className="bot-idea"
              disabled={said || !row.up}
              onClick={() => say(i.say)}
            >
              <b>{i.say}</b>
              <span className="muted">{i.note}</span>
            </button>
          ))}
      </div>
      {!all && (
        <button
          type="button"
          className="btn ghost sm bot-more"
          onClick={() => setAll(true)}
        >
          {t('helper.offersMore')}
        </button>
      )}
    </>
  )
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
