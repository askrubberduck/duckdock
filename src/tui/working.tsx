import { useState } from 'react'

import { TICK_MS, useElapsed, useTick } from '../client/clock.ts'
import { statFoot } from '../client/look.ts'
import { readTips } from '../client/prefs.ts'
import type { nowStep } from '../client/steps.ts'
import { workingText } from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import type { DiffStat } from '../protocol.ts'
import { cut, KEYS, keyText } from './keys.ts'
import { C } from './views.tsx'

const RIPPLE = ['·', '∘', '○', '◯', '○', '∘']
const TURN_DIFF = keyText(KEYS.find((b) => b.id === 'turnDiff')!)

export function Working({
  from,
  turn,
  step,
  width,
  tips,
  stat,
  diffKey,
}: {
  from: number
  turn: number
  step?: ReturnType<typeof nowStep>
  width: number
  tips?: boolean // absent: the prefs file's, read once a turn (readTips)
  stat?: DiffStat[] // Session.turnStat's: the turn's files so far, beside its time
  diffKey?: boolean // its key (turnDiff) opens their diff: a git project's
}) {
  useTick(true)
  const [tip] = useState(() => tips ?? readTips())
  const now = Date.now()
  const age = useElapsed(step?.at) || undefined,
    total = useElapsed(from)
  const list = t('work.tipsTui').split('\n')
  const f = stat && statFoot(stat)
  return (
    <box
      flexDirection="column"
      marginTop={1}
      flexShrink={0}
    >
      <box flexDirection="row">
        <text
          fg={C.text}
          wrapMode="none"
          flexGrow={1}
        >
          <span fg={C.dim}>{RIPPLE[Math.floor(now / TICK_MS) % RIPPLE.length]}</span>{' '}
          {cut(step?.text ? `${step.text}…` : workingText(turn), width - (age?.length ?? 0) - 3)}
        </text>
        {age && (
          <text
            fg={C.text}
            wrapMode="none"
            flexShrink={0}
          >
            {` ${age}`}
          </text>
        )}
      </box>
      {tip && (
        <text fg={C.dim}>
          {'  ⎿  '}
          {t('work.tip')}: {list[turn % list.length]}
        </text>
      )}
      <text fg={C.dim}>
        {total}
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
      </text>
    </box>
  )
}
