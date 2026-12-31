import { poolWaits } from '../client/box/box.ts'
import { todoCount } from '../client/chat/steps.ts'
import { alarmText, type TurnLine } from '../client/chat/transcript.ts'
import { spinFrame, useElapsed, useTick } from '../client/clock.ts'
import { statFoot } from '../client/look.ts'
import { t, tn } from '../i18n/index.ts'
import type { DiffStat } from '../protocol.ts'
import { cut, KEYS, keyText } from './keys.ts'
import { C } from './views.tsx'

const TURN_DIFF = keyText(KEYS.find((b) => b.id === 'turnDiff')!)

// The one line at the transcript's end (transcript.ts turnLine), as the app's chat.tsx TurnStatus. from: the turn's
// start; to: its clock stopped (the host offline); wait: the human's wait's start.
export function Working({
  line,
  from,
  to,
  wait,
  host,
  width,
  stat,
  diffKey,
}: {
  line: TurnLine
  from: number
  to?: number
  wait?: number
  host: string
  width: number
  stat?: DiffStat[] // Session.turnStat's: the turn's files so far
  diffKey?: boolean // its key (turnDiff) opens their diff: a git project's
}) {
  useTick(true)
  const total = useElapsed(from, to, true),
    waited = useElapsed(line.k === 'ask' ? wait : undefined, undefined, true)
  const mark =
    line.k === 'ask' ? (
      <span fg={C.accent}>!</span>
    ) : line.k === 'off' || line.k === 'retry' ? (
      <span fg={C.dim}>•</span>
    ) : (
      <span fg={C.dim}>{spinFrame(Date.now())}</span>
    )
  const f = line.k === 'work' && stat ? statFoot(stat) : undefined
  const n = line.k === 'work' && line.todos ? todoCount(line.todos) : undefined
  const what =
    line.k === 'ask'
      ? `${t(line.plan ? 'turn.plan' : 'turn.ask')} ${waited}`
      : line.k === 'retry'
        ? line.text
        : line.k === 'compact'
          ? t('turn.compact')
          : line.k === 'off'
            ? t('chat.hostOffline', { host })
            : undefined
  const tail = what ? `  ${t('turn.total')} ${total}` : ''
  return (
    <box
      flexDirection="row"
      marginTop={1}
      flexShrink={0}
    >
      <text
        fg={C.text}
        wrapMode="none"
        flexGrow={1}
      >
        {mark} {what ? cut(what, width - tail.length - 2) : total}
        {line.k === 'work' && line.pool && ` · ${poolWaits(line.pool)}`}
        {n && ` · ${t('turn.todos', { done: n.done, total: n.total })}`}
        {line.k === 'bg' && line.n > 0 && ` · ${tn('turn.bg', line.n)}`}
        {line.k === 'bg' && line.alarm && ` · ${alarmText(line.alarm)}`}
        {f && f.files > 0 && (
          <>
            {` · ${tn('count.files', f.files)} `}
            <span fg={C.ok}>{`+${f.add}`}</span> <span fg={C.err}>{`−${f.del}`}</span>
            {diffKey && (
              <>
                {' · '}
                <span fg={C.accentText}>{TURN_DIFF}</span>
                {` ${t('tui.turnDiffHint')}`}
              </>
            )}
          </>
        )}
        {tail && <span fg={C.dim}>{tail}</span>}
      </text>
    </box>
  )
}
