/** @jsxImportSource react */
// The Factory screen's small pieces: an item's verdict and view buttons.
import type { ScreenProject } from '../client/factory-screen.ts'
import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { type FactoryItem, type Session } from '../protocol.ts'
import { Verdict } from './chat-cards.tsx'
import { links } from './markdown.tsx'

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

// An item's views (ViewSettings), a button each by name: open in a tab at once (it builds there unless ready),
// spinning while it builds, red with its log's tail when it failed (a click builds it again).
export const openView = (host: string, i: FactoryItem, name: string) =>
  links.view({ host, name, target: i.key, at: { project: i.project, key: i.key }, ws: i.workspace })

export const viewTip = (v: NonNullable<FactoryItem['views']>[number] | undefined, name: string) =>
  v?.state === 'failed'
    ? t('view.failedTip', { log: v.log ?? '' })
    : t(v?.state === 'ready' ? 'view.openTip' : 'view.buildTip', { name })

export const ViewButtons = ({ host, i, names }: { host: string; i: FactoryItem; names: string[] }) => (
  <>
    {names.map((name) => {
      const v = i.views?.find((x) => x.name === name)
      return (
        <button
          key={name}
          className={`btn sm${v?.state === 'failed' ? ' danger' : ''}`}
          data-view={name}
          disabled={v?.state === 'building'}
          title={viewTip(v, name)}
          onClick={() => openView(host, i, name)}
        >
          {v?.state === 'building' && <span className="spin" />}
          {name}
          {v && v.state !== 'building' && (
            <span className={`badge ${v.state === 'ready' ? 'ok' : 'err'}`}>{t(`view.${v.state}`)}</span>
          )}
        </button>
      )
    })}
  </>
)

// A project on the screen (client/factory-screen.ts).
export type FactoryProject = ScreenProject
