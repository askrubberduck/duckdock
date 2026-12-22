/** @jsxImportSource react */
// The Factory screen's small pieces: a matter's stages, an item's verdict and view buttons.
import type { ScreenProject } from '../client/factory-screen.ts'
import { answerWord, fp, type Stages as Answers, stagesBy } from '../client/lane.ts'
import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { FACTORY_DECIDE, type FactoryItem, type Session } from '../protocol.ts'
import { Verdict } from './chat-cards.tsx'
import { links } from './markdown.tsx'

export const pct = (x: number) => Math.round(x * 100)

// A bar of p with a tick at the pass mark (the app's stage strip).
// n: its place among the answers, its grow's delay (Stages fresh).
const PBar = ({ p, pass, n = 0 }: { p: number; pass: number; n?: number }) => (
  <span className="fac-lb fac-pb">
    <i style={{ width: `${pct(p)}%`, animationDelay: `${n * 100}ms` }} />
    <b style={{ left: `${pct(pass)}%` }} />
  </span>
)
// Decide's answers on a matter (stagesOf), each its question, a bar of p with the pass marked, p and the answer when not
// yes/no/none (a shadow one a dashed ghost, said so); then, with one in effect, settled · verdict · who. fresh: a decision just came
// (motion.ts decide), its bars grow in turn.
export function Stages({ s, fresh }: { s: Answers; fresh?: boolean }) {
  const { who, settled } = stagesBy(s)
  return (
    <div
      className="fac-stages-in"
      data-fresh={fresh || undefined}
      data-stages
    >
      <span className="muted">{who}</span>
      {s.map((x, n) => (
        <span
          key={x.question}
          className={`fac-stage ${x.outcome}`}
          data-q={x.question}
        >
          <span className="mono">{x.question}</span>
          <PBar
            p={x.p ?? 0}
            pass={FACTORY_DECIDE.pass}
            n={n}
          />
          <span className="mono">{fp(x.p ?? 0)}</span>
          {answerWord(x.verdict) && <span>{x.verdict}</span>}
          {x.outcome === 'shadow' && <span className="muted">{t('factory.outcome.shadow')}</span>}
        </span>
      ))}
      {settled && (
        <span
          className="rg"
          data-tail
        >
          {t('factory.st.settled', { what: settled })}
        </span>
      )}
    </div>
  )
}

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
