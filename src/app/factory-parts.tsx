/** @jsxImportSource react */
// The Factory screen's small pieces: a matter's stages, an item's verdict and view buttons, the projects it shows.
import { answerWord, byText, decidingOf, fp, lineProjects, type stagesOf } from '../client/lane.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import {
  decidePass,
  WATCH_MODEL,
  watchPass,
  type FactoryItem,
  type FactorySettings,
  type Result,
  type Session,
} from '../protocol.ts'
import { Verdict } from './chat-cards.tsx'
import { links } from './markdown.tsx'
import { lab } from './models.tsx'
import { isRemote } from './tauri.ts'

export const pct = (x: number) => Math.round(x * 100)

// A bar of p with a tick at the pass mark (the app's stage strip).
// n: its place among the answers, its grow's delay (Stages fresh).
const PBar = ({ p, pass, n = 0 }: { p: number; pass: number; n?: number }) => (
  <span className="fac-lb fac-pb">
    <i style={{ width: `${pct(p)}%`, animationDelay: `${n * 100}ms` }} />
    <b style={{ left: `${pct(pass)}%` }} />
  </span>
)
// A matter's rungs (the TUI's stageSegs), the card's strip in its track (its matter is live: factory.list's decisions
// are its open matters'): decide's answers, each its question, a bar of p with the pass marked, p and the answer when
// not yes/no/none (a shadow one a dashed ghost, said so); → product «verdict» and its reason; → watch, its answer, bar
// and p. tail: where it goes on: → you: why (the human's, accent), → you «their answer», → product… or watch… while
// it decides, else settled · verdict · who. fresh: a decision just came (motion.ts decide), its bars grow in turn.
export function Stages({
  s,
  config,
  fresh,
  tail,
}: {
  s: ReturnType<typeof stagesOf>
  config: FactorySettings | undefined
  fresh?: boolean
  tail?: boolean
}) {
  const d = s.product,
    w = d?.watch
  const who = decidingOf(s)
  const end = !tail
    ? null
    : who === 'you'
      ? { hu: true, text: `→ ${t('factory.term.st.you')}: ${d?.text ?? d?.matter}` }
      : d?.outcome === 'confirmed' || d?.outcome === 'rejected'
        ? { text: `→ ${t('factory.term.st.you')} «${t(`factory.outcome.${d.outcome}`)}»` }
        : who === 'product' || who === 'watch'
          ? { text: `→ ${t('factory.st.deciding', { who: t(`factory.stage.${who}`) })}` }
          : {
              settled: true,
              text: t('factory.st.settled', {
                what: [
                  d?.verdict ?? s.fast.find((x) => answerWord(x.verdict))?.verdict,
                  d ? byText(d.by, null) : t('factory.by.decide'),
                ]
                  .filter(Boolean)
                  .join(' · '),
              }),
            }
  return (
    <div
      className={tail ? 'fac-stages-in strip' : 'fac-stages-in small'}
      data-fresh={fresh || undefined}
      data-stages
    >
      {s.fast.length > 0 && <span className="dim">{t('factory.by.decide')}</span>}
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
          {x.outcome === 'shadow' && <span className="dim">{t('factory.outcome.shadow')}</span>}
        </span>
      ))}
      {d && (
        <span
          className="fac-stage-product"
          title={d.reason ?? undefined}
        >
          <span className="dim">
            {s.fast.length > 0 && '→ '}
            {t('factory.stage.product')}
          </span>{' '}
          {d.verdict ? `«${d.verdict}»` : t(`factory.outcome.${d.outcome}`)}
          {d.reason && <span className="dim"> {d.reason}</span>}
        </span>
      )}
      {w && (
        <span className={`fac-stage ${w.answer === 'ok' ? 'applied' : 'unsure'}`}>
          <span className="dim">→ {t('factory.stage.watch')}</span>
          <span>{w.answer}</span>
          <PBar
            p={w.p}
            pass={watchPass(config)}
            n={s.fast.length}
          />
          <span className="mono">{fp(w.p)}</span>
        </span>
      )}
      {end && (
        <span
          className={end.hu ? 'hu' : end.settled ? 'rg' : undefined}
          data-tail
        >
          {end.text}
        </span>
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
    by={by && `${by.agent} ${by.model ?? t('common.default')}`}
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
          className={`sm fac-view${v?.state === 'failed' ? ' failed' : ''}`}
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
export const sameFamily = (c?: FactorySettings) =>
  !!c?.product && WATCH_MODEL.exec(c.watch?.model ?? '')?.[1] === 'claude'
// A project shows while its line is set up, has items or is halted; its name from the host's list.
export const projectsOf = (shown: [string, Result<'factory.list'>][]) =>
  shown.flatMap(([host, r]) => {
    const h = state.hosts.find((x) => x.name === host)
    return lineProjects(r).map((id) => ({
      host,
      id,
      name: h?.projects.find((p) => p.id === id)?.name ?? id,
      views: (lab('views') && !isRemote && h?.projects.find((p) => p.id === id)?.views) || [],
      halted: r.halted[id],
      paused: (r.paused ?? []).includes(id),
      config: r.configured[id],
      items: r.items.filter((i) => i.project === id),
      log: r.log.filter((l) => l.project === id),
      events: r.events.filter((e) => e.project === id),
      decisions: (r.decisions ?? []).filter((d) => d.project === id),
      admission: r.admission?.[id],
      signoff: r.signoff?.[id],
      releases: r.releases?.[id],
      week: r.week[id] ?? 0,
      mergeQueue: r.mergeQueue[id],
    }))
  })
export type FactoryProject = ReturnType<typeof projectsOf>[number]

// A gate proposal's verdict keys, while its card is open (factory.tsx binds them).
export const GATE_KEYS: Record<string, 'kill' | 'defer' | 'clarify' | 'research'> = {
  k: 'kill',
  d: 'defer',
  c: 'clarify',
  r: 'research',
}
