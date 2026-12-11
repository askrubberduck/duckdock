/** @jsxImportSource react */
// The Factory screen's small pieces: a matter's stages, an item's verdict and view buttons.
import { Fragment } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import type { ScreenProject } from '../client/factory-screen.ts'
import { answerWord, fp, rungsOf, type stagesOf } from '../client/lane.ts'
import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { decidePass, watchPass, type FactoryItem, type FactorySettings, type Session } from '../protocol.ts'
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
// A matter's rungs (rungsOf): decide's answers, each its question, a bar of p with the pass marked, p and the answer
// when not yes/no/none (a shadow one a dashed ghost, said so); → product «verdict» and its reason, or → product… while
// it decides; → watch, its answer, bar and p → its outcome, and → watch… while it still watches; → you: why (the
// human's, accent) or → you «their answer»; else settled · verdict · who. fresh: a decision just came (motion.ts
// decide), its bars grow in turn.
export function Stages({
  s,
  config,
  fresh,
}: {
  s: ReturnType<typeof stagesOf>
  config: FactorySettings | undefined
  fresh?: boolean
}) {
  const tail = (who: 'product' | 'watch') => (
    <span
      key={`${who}…`}
      data-tail
    >
      → {t('factory.st.deciding', { who: t(`factory.stage.${who}`) })}
    </span>
  )
  return (
    <div
      className="fac-stages-in"
      data-fresh={fresh || undefined}
      data-stages
    >
      {rungsOf(s).map((r) =>
        r.kind === 'decide' ? (
          <Fragment key="decide">
            <span className="muted">{t('factory.by.decide')}</span>
            {s.fast.map((x, n) => (
              <span
                key={x.question}
                className={`fac-stage ${x.outcome}`}
                data-q={x.question}
              >
                <span className="mono">{x.question}</span>
                <PBar
                  p={x.p ?? 0}
                  pass={decidePass(config, x.question)}
                  n={n}
                />
                <span className="mono">{fp(x.p ?? 0)}</span>
                {answerWord(x.verdict) && <span>{x.verdict}</span>}
                {x.outcome === 'shadow' && <span className="muted">{t('factory.outcome.shadow')}</span>}
              </span>
            ))}
          </Fragment>
        ) : r.kind === 'product' ? (
          r.now ? (
            tail('product')
          ) : (
            <span
              key="product"
              className="fac-stage-product trunc"
              title={r.d.reason ?? undefined}
            >
              <span className="muted">
                {s.fast.length > 0 && '→ '}
                {t('factory.stage.product')}
              </span>{' '}
              {r.d.verdict ? `«${r.d.verdict}»` : t(`factory.outcome.${r.d.outcome}`)}
              {r.d.reason && <span className="muted"> {r.d.reason}</span>}
            </span>
          )
        ) : r.kind === 'watch' ? (
          <Fragment key="watch">
            {r.w && (
              <span className={`fac-stage ${r.w.answer === 'ok' ? 'applied' : 'unsure'}`}>
                <span className="muted">→ {t('factory.stage.watch')}</span>
                <span>{r.w.answer}</span>
                <PBar
                  p={r.w.p}
                  pass={watchPass(config)}
                  n={s.fast.length}
                />
                <span className="mono">{fp(r.w.p)}</span>
                {!r.now && <span className="muted">→ {t(`factory.outcome.${r.d.outcome}`)}</span>}
              </span>
            )}
            {r.now && tail('watch')}
          </Fragment>
        ) : (
          <span
            key={r.kind}
            className={r.kind === 'human' && r.now ? 'hu' : r.kind === 'settled' ? 'rg' : undefined}
            data-tail
          >
            {r.kind === 'settled'
              ? t('factory.st.settled', { what: r.what })
              : r.now
                ? `→ ${t('factory.term.st.you')}: ${r.d.text ?? r.d.matter}`
                : `→ ${t('factory.term.st.you')} «${t(`factory.outcome.${r.d.outcome}`)}»`}
          </span>
        ),
      )}
    </div>
  )
}

// The run's latest review, with its reviewer chat's agent and model.
export const ItemVerdict = ({
  v,
  by,
  open,
}: {
  v: NonNullable<FactoryItem['verdict']>
  by?: Session
  open?: boolean
}) => (
  <Verdict
    criteria={v.criteria}
    notes={v.notes}
    by={by && `${AGENT_NAME[by.agent]} ${by.model ?? t('common.default')}`}
    open={open}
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
          className={`btn sm fac-view${v?.state === 'failed' ? ' failed' : ''}`}
          data-view={name}
          disabled={v?.state === 'building'}
          title={viewTip(v, name)}
          onClick={() => openView(host, i, name)}
        >
          {v?.state === 'building' && <span className="spin" />}
          {name}
          {v && v.state !== 'building' && (
            <span className={`fac-vtag ${v.state === 'ready' ? 'ok' : 'err'}`}>{t(`view.${v.state}`)}</span>
          )}
        </button>
      )
    })}
  </>
)

// The watch of the same family as the product (claude, its only agent): no independent check.
export const sameFamily = (c?: FactorySettings) => {
  const m = c?.product && c.watch?.model
  return !!m && m.agent !== 'typesafe' && AGENT_TRAITS[m.agent].anthropic
}
// A project on the screen (client/factory-screen.ts).
export type FactoryProject = ScreenProject
