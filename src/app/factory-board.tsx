/** @jsxImportSource react */
// Factory › Line: the host board (each host's wip slots by project, its CPU and memory) and a project's release row
// (its candidate's runs and the R1–R5 facts).
import { candidateFacts, candidateOf, factGlyph, factRole, type factsOf, needsHuman, short } from '../client/lane.ts'
import { heldOf, hot, hotLine, loadOf, type Loads } from '../client/system.ts'
import { t } from '../i18n/index.ts'
import type { Result } from '../protocol.ts'
import type { FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'

// A scale of facts (factGlyph): met ✓, the current ✋ (the human's) or ✗, ahead ·; each its id in its title, its colour
// factRole's (the TUI's too).
export const Facts = ({ facts }: { facts: ReturnType<typeof factsOf> }) => (
  <span className="fac-facts">
    {facts.map((f) => (
      <span
        key={f.id}
        className={`fac-fact${f.mark ? ` ${f.mark}` : ''}`}
        data-role={factRole(f)}
        title={f.id}
      >
        {factGlyph(f)}
      </span>
    ))}
  </span>
)

const Bar = ({ label, v, text, hot }: { label: string; v: number; text: string; hot: boolean }) => (
  <div className={`fac-ldr${hot ? ' hot' : ''}`}>
    <span>{label}</span>
    <span className="fac-lb">
      <i style={{ width: `${Math.min(v, 1) * 100}%` }} />
    </span>
    <span className="v">{text}</span>
  </div>
)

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
        const l = s && loadOf(s)
        return (
          <div
            key={host}
            className={`fac-light${s && hot(s) ? ' hot' : ''}`}
            data-host={host}
            data-s={state}
            title={s ? hotLine(host, s) : undefined}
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
                />
                <Bar
                  label={t('factory.board.mem')}
                  {...l.mem}
                />
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

// A project's release candidate: the merged runs it joins, R1–R5 from their wait; R5 (the human's sign-off) orange,
// its button here.
export function releaseRow(p: FactoryProject, client: Client, act: (p: Promise<unknown>) => Promise<void>) {
  const runs = candidateOf(p.items)
  if (!runs.length && !p.signoff) return null
  const facts = candidateFacts(runs, p.signoff),
    hu = facts.some((f) => f.id === 'R5' && f.mark === 'c')
  return (
    <div
      className={`fac-rel${hu ? ' hu' : ''}`}
      data-release
    >
      <b>{t('factory.rel.candidate')}</b>
      <span className="mono dim">{p.signoff ? short(p.signoff) : ''}</span>
      <Facts facts={facts} />
      <span
        className="dim small"
        title={runs[0]?.releaseWait ?? undefined}
      >
        {t('factory.rel.joined', { n: runs.length })} {runs.map((i) => i.key).join(' · ')}
      </span>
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
  )
}
