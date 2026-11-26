import { useState } from 'react'

import { readTips } from '../client/prefs.ts'
import type { nowStep } from '../client/steps.ts'
import { timer } from '../client/store.ts'
import { workingText } from '../client/transcript.ts'
import { t } from '../i18n/index.ts'
import { cut } from './keys.ts'
import { C, useTick } from './views.tsx'

const RIPPLE = ['·', '∘', '○', '◯', '○', '∘']

export function Working({
  from,
  turn,
  step,
  width,
  tips,
}: {
  from: number
  turn: number
  step?: ReturnType<typeof nowStep>
  width: number
  tips?: boolean // absent: the prefs file's, read once a turn (readTips)
}) {
  useTick(true)
  const [tip] = useState(() => tips ?? readTips())
  const now = Date.now()
  const age = step?.at !== undefined ? timer(now - Math.min(now, step.at)) : undefined
  const list = t('work.tipsTui').split('\n')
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
          {/* one spinner at a time: a running call's row has its own */}
          <span fg={C.dim}>{step?.carded ? ' ' : RIPPLE[Math.floor(now / 120) % RIPPLE.length]}</span>{' '}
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
      {tip && !step && (
        <text fg={C.dim}>
          {'  ⎿  '}
          {t('work.tip')}: {list[turn % list.length]}
        </text>
      )}
      <text fg={C.dim}>{timer(now - Math.min(now, from))}</text>
    </box>
  )
}
