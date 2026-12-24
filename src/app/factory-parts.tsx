/** @jsxImportSource react */
// The Factory screen's small pieces: an item's verdict.
import type { ScreenProject } from '../client/factory-screen.ts'
import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { type FactoryItem, type Session } from '../protocol.ts'
import { Verdict } from './chat-cards.tsx'

export const pct = (x: number) => Math.round(x * 100)

// The run's latest review, with its reviewer chat's agent and model.
export const ItemVerdict = ({ v, by }: { v: NonNullable<FactoryItem['verdict']>; by?: Session }) => (
  <Verdict
    criteria={v.criteria}
    notes={v.notes}
    by={by && `${AGENT_NAME[by.agent]} ${by.model ?? t('common.default')}`}
    open
  />
)

// A project on the screen (client/factory-screen.ts).
export type FactoryProject = ScreenProject
