/** @jsxImportSource react */
// Factory › Line: the host board (each host's wip slots by project, its CPU and memory) and a project's release row
// (its candidate's runs and the R1–R5 facts).
import {
  candidateFacts,
  candidateOf,
  factGlyph,
  factRole,
  type factsOf,
  needsHuman,
  releaseLine,
  short,
  spark,
} from '../client/lane.ts'
import { ageOf, STAMP_MS } from '../client/motion.ts'
import { heldOf, hot, hotLine, loadOf, type Loads, pulsing, seriesOf, trendOf } from '../client/system.ts'
import { t, tn } from '../i18n/index.ts'
import type { HostSystem, Result } from '../protocol.ts'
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
    <span className="spark">{spark(xs, [0, 1])}</span>
  </div>
)
// A host's light's title: its machine, its load averages, then why it is hot.
const titleOf = (host: string, s: HostSystem) =>
  [
    `${host} · ${s.cpuModel} · ${s.cpus} cpus · ${Math.round(s.memTotal / 2 ** 30)} GB · ${s.os}`,
    `${t('settings.sys.load')} ${s.load.map((x) => x.toFixed(2)).join(' / ')}`,
    ...(hot(s) ? [hotLine(host, s)] : []),
  ].join('\n')

// A host's light: stopped (all its lines halted or paused), needs you, a provider out, running (a slot held), else idle. Hot
// (load over its cores, memory over 90%) is yellow; orange is only "needs you". Both are render functions, not
// components: the Line's tests find their elements in its tree.
// stop: the whole line stopped (andon), the board in a red frame.
export function hostBoard(
  shown: [string, Result<'factory.list'>][],
  projects: FactoryProject[],
  loads: Loads,
  stop: boolean,
) {
  if (!shown.length) return null
  return (
    <div className={`fac-board${stop ? ' stop' : ''}`}>
      {shown.map(([host, r]) => {
        const ps = projects.filter((p) => p.host === host),
          held = heldOf(r.slots),
          s = loads[host]?.at(-1)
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
        const l = s && loadOf(s),
          xs = seriesOf(loads[host])
        return (
          <div
            key={host}
            className={`fac-light${s && hot(s) ? ' hot' : ''}`}
            data-host={host}
            data-s={state}
            title={s ? titleOf(host, s) : undefined}
          >
            <span className="bulb" />
            <div className="h">
              <b>{host}</b> <span className="s">{t(`factory.board.${state}`)}</span>
            </div>
            <div
              className="sl"
              data-slots
            >
              {t('factory.board.host')} <b>{`${held}/${r.slots.wip ?? '–'}`}</b>
              {ps.map((p) => (
                <span key={p.id}>
                  {' · '}
                  {p.name} {`${r.slots.held[p.id] ?? 0}/${p.config?.wip ?? '–'}`}
                </span>
              ))}
            </div>
            {l && (
              <>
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
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

// A project's release line: its candidate (the merged runs that join it, drawn under it in the lane table), the tag
// it gets, R1–R5 from their wait, then what it waits for; R5 (the human's sign-off) orange, its button here. Under
// it the last tags, the tickets each shipped.
export function releaseRow(p: FactoryProject, client: Client, act: (p: Promise<unknown>) => Promise<void>) {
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
        >
          <b>◉ {rl?.next ? t('factory.rel.candidateOf', { tag: rl.next }) : t('factory.rel.candidate')}</b>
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
