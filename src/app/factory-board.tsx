/** @jsxImportSource react */
// Factory › Line: the Andon board (each host's wip slots by project, its CPU and memory, the providers out, the sign)
// and a project's release row (its candidate's runs and the R1–R5 facts).
import {
  andon,
  candidateFacts,
  candidateOf,
  factGlyph,
  factRole,
  type factsOf,
  type LineStats,
  needsHuman,
  releaseLine,
  short,
} from '../client/lane.ts'
import { providerOut } from '../client/look.ts'
import { ageOf, STAMP_MS } from '../client/motion.ts'
import { heldOf, hot, hotLine, LOAD_HISTORY, loadOf, type Loads, pulsing, seriesOf, trendOf } from '../client/system.ts'
import { t, tn } from '../i18n/index.ts'
import { RUNNING, type HostSystem, type Result } from '../protocol.ts'
import type { FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'

// A scale of facts (factGlyph): met ✓, the current ✋ (the human's) or ✗, ahead ·; each its id in its title, or before
// it (ids: R1 ✓ R2 ✗ …), its colour factRole's (the TUI's too); lit: those that just changed (motion.ts litOf), a pop.
export const Facts = ({
  facts,
  ids,
  lit = [],
}: {
  facts: ReturnType<typeof factsOf>
  ids?: boolean
  lit?: number[]
}) => (
  <span className="fac-facts">
    {facts.map((f, n) => (
      <span
        key={f.id}
        className={`fac-fact${f.mark ? ` ${f.mark}` : ''}${lit.includes(n) ? ' lit' : ''}`}
        data-role={factRole(f)}
        title={f.id}
      >
        {ids && <span className="fac-fid">{f.id} </span>}
        {factGlyph(f)}
      </span>
    ))}
  </span>
)

// A series (0–1, oldest first, at most LOAD_HISTORY) as an SVG line, right-aligned in its box.
const Spark = ({ xs }: { xs: number[] }) => (
  <svg
    className="spark"
    viewBox={`0 0 ${LOAD_HISTORY - 1} 10`}
    preserveAspectRatio="none"
    aria-hidden
  >
    {xs.length > 1 && (
      <polyline
        points={xs
          .map((v, n) => `${n + LOAD_HISTORY - xs.length},${(10 - Math.min(Math.max(v, 0), 1) * 10).toFixed(1)}`)
          .join(' ')}
      />
    )}
  </svg>
)
// A bar: its share now, its text and way (trendOf), its history's spark (0–1); pulse: a check just started there.
const Bar = ({
  label,
  v,
  text,
  hot,
  xs,
  pulse = false,
}: {
  label: string
  v: number
  text: string
  hot: boolean
  xs: number[]
  pulse?: boolean
}) => (
  <div
    className={`fac-ldr${hot ? ' hot' : ''}${pulse ? ' pulse' : ''}`}
    data-bar={label}
  >
    <span>{label}</span>
    <span className="fac-lb">
      <i style={{ width: `${Math.min(v, 1) * 100}%` }} />
    </span>
    <span className="v">
      {text} {trendOf(xs)}
    </span>
    <Spark xs={xs} />
  </div>
)
// A host's light's title: its machine, its load averages, then why it is hot.
const titleOf = (host: string, s: HostSystem) =>
  [
    `${host} · ${s.cpuModel} · ${s.cpus} cpus · ${Math.round(s.memTotal / 2 ** 30)} GB · ${s.os}`,
    `${t('settings.sys.load')} ${s.load.map((x) => x.toFixed(2)).join(' / ')}`,
    ...(hot(s) ? [hotLine(host, s)] : []),
  ].join('\n')

// The Andon board: its label, a light per host, a cell per provider out (its probes, Resume), then the sign. A light:
// stopped (all its lines halted or paused), needs you, a provider out, running (a slot held), else idle; its line says
// what runs there or why not (finishing, the provider out, hot and its cause). Hot (load over its cores, memory over
// 90%) is yellow; orange is only "needs you". A render function, not a component: the Line's tests find its elements.
// The whole line stopped (andon): the board in a red frame, the sign red.
export function hostBoard(
  shown: [string, Result<'factory.list'>][],
  projects: FactoryProject[],
  loads: Loads,
  s: LineStats,
  out: (host: string, key: string) => void,
) {
  if (!shown.length) return null
  const nx = s.next,
    a = andon(
      s,
      typeof nx === 'object'
        ? shown.find(([, r]) => typeof r.next === 'object' && r.next.key === nx.key)?.[0]
        : undefined,
    ),
    outs = shown.flatMap(([host, r]) => r.providers.map((x) => ({ host, x })))
  return (
    <div
      className={`fac-board${a.stopped ? ' stop' : ''}`}
      style={{
        gridTemplateColumns: `64px repeat(${shown.length}, minmax(0, 268px))${' auto'.repeat(outs.length)} minmax(0, 1fr)`,
      }}
    >
      <span className="lbl">{t('factory.board.andon')}</span>
      {shown.map(([host, r]) => {
        const ps = projects.filter((p) => p.host === host),
          held = heldOf(r.slots),
          sys = loads[host]?.at(-1),
          on = r.items.filter((i) => RUNNING.includes(i.state))
        const state =
          ps.length && ps.every((p) => p.halted || p.paused)
            ? 'stop'
            : r.items.some(needsHuman)
              ? 'needs'
              : r.providers.length
                ? 'out'
                : held
                  ? 'run'
                  : 'idle'
        const l = sys && loadOf(sys),
          xs = seriesOf(loads[host]),
          heat = sys && hot(sys)
        const line =
          state === 'stop'
            ? [t('factory.board.stop'), on.length && t('factory.board.finishing', { n: on.length })]
                .filter(Boolean)
                .join(' · ')
            : state === 'out'
              ? t('factory.board.outOf', {
                  who: [...new Set(r.providers.map((x) => x.agent))].join(', '),
                  n: on.length,
                })
              : heat
                ? [t('factory.board.hot'), on.some((i) => i.state === 'claimed') && t('factory.board.checking')]
                    .filter(Boolean)
                    .join(' · ')
                : state === 'needs' || !on.length
                  ? t(`factory.board.${state}`)
                  : on.map((i) => i.key).join(' ')
        return (
          <div
            key={host}
            className={`fac-light${heat ? ' hot' : ''}`}
            data-host={host}
            data-s={state}
            title={sys ? titleOf(host, sys) : undefined}
          >
            <span className="bulb" />
            <div className="h">
              {host} <span className="s">{line}</span>
            </div>
            <div
              className="sl"
              data-slots
            >
              {t('factory.board.host')} <b>{`${held}/${r.slots.wip ?? '–'}`}</b>
              {ps.map((p) => {
                const n = r.slots.held[p.id] ?? 0,
                  max = p.config?.wip
                return (
                  <span key={p.id}>
                    {' · '}
                    {p.name} {max != null && n >= max ? <b>{`${n}/${max}`}</b> : `${n}/${max ?? '–'}`}
                  </span>
                )
              })}
            </div>
            {l && (
              <div className="ld">
                <Bar
                  label={t('factory.board.cpu')}
                  {...l.cpu}
                  xs={xs.cpu}
                  pulse={pulsing(host)}
                />
                <Bar
                  label={t('factory.board.mem')}
                  {...l.mem}
                  xs={xs.mem}
                />
              </div>
            )}
          </div>
        )
      })}
      {outs.map(({ host, x }) => {
        const o = providerOut(x),
          fresh = ageOf('probe', `${host}/${x.key}`) < STAMP_MS // the newest probe's mark: in as it failed
        return (
          <div
            key={`${host}/${x.key}`}
            className="fac-out"
            data-provider={x.key}
          >
            <span>
              {o.text}
              <small>{host}</small>
            </span>
            {o.probes > 0 && (
              <span
                className="fac-probes"
                data-probes={o.probes}
                title={x.reason}
              >
                {Array.from({ length: o.probes }, (_, n) => (
                  <i
                    key={n}
                    className={fresh && n === o.probes - 1 ? 'enter' : undefined}
                  />
                ))}
              </span>
            )}
            <button
              className="sm"
              onClick={() => out(host, x.key)}
            >
              {t('factory.providerResume')}
            </button>
          </div>
        )
      })}
      <div
        className="fac-sign"
        data-sign
      >
        {a.head}
        <small>{a.sub}</small>
      </div>
    </div>
  )
}

// A project's release line: its candidate (the merged runs that join it, drawn under it), the tag it gets, R1–R5
// from their wait, then what it waits for; R5 (the human's sign-off) orange, its button here. A click or Enter opens
// its inspector (open), its title a button for the keyboard. Under it the last tags, the tickets each shipped.
export function releaseRow(
  p: FactoryProject,
  client: Client,
  act: (p: Promise<unknown>) => Promise<void>,
  open: () => void,
  on: boolean, // its inspector open
) {
  const runs = candidateOf(p.items),
    rl = p.releases,
    tags = rl?.tags ?? []
  if (!runs.length && !p.signoff && !tags.length) return null
  const facts = candidateFacts(runs, p.signoff),
    hu = facts.some((f) => f.id === 'R5' && f.mark === 'c'),
    sha = rl?.sha ?? p.signoff,
    line = releaseLine(runs[0]?.releaseWait)
  return (
    <>
      {(runs.length > 0 || p.signoff) && (
        <div
          className={`fac-rel${hu ? ' hu' : ''}`}
          data-release
          role="group"
          // its inspector's anchor: a press on the row while it is open closes it, it does not open it again
          aria-haspopup="dialog"
          aria-expanded={on}
          onClick={(e) => !(e.target as Element).closest?.('button') && open()}
        >
          <button
            className="fac-rel-open"
            aria-haspopup="dialog"
            aria-expanded={on}
            onClick={open}
          >
            ◉ {rl?.next ? t('factory.rel.candidateOf', { tag: rl.next }) : t('factory.rel.candidate')}
          </button>
          <span className="mono dim">{sha ? short(sha) : ''}</span>
          <Facts
            facts={facts}
            ids
          />
          {line && (
            <span
              className="dim small"
              title={runs[0]?.releaseWait ?? undefined}
            >
              {line === 'hold' ? t('factory.rel.hold') : line}
            </span>
          )}
          <span className="grow" />
          {p.signoff && (
            <button
              className="sm primary"
              title={p.signoff}
              onClick={() => act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! }))}
            >
              {t('factory.signoff', { sha: short(p.signoff) })}
            </button>
          )}
        </div>
      )}
      {tags.map((x) => (
        <div
          key={x.tag}
          className="fac-tag"
          data-tag={x.tag}
        >
          {/* a tag just cut: stamped on (motion.ts tag) */}●{' '}
          <b className={ageOf('tag', `${p.host}/${p.id}/${x.tag}`) < STAMP_MS ? 'enter' : undefined}>{x.tag}</b>{' '}
          <span title={x.sha}>{short(x.sha)}</span> · {tn('factory.rel.tagged', x.n)}
        </div>
      ))}
    </>
  )
}
