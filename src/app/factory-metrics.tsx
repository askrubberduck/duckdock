/** @jsxImportSource react */
// ⚙ the Factory's numbers (client/metrics.ts) over the projects shown (as hooks/use-metrics.ts read them), then its
// settings. A popover at the top right; a drawer on a tablet, the whole screen on a phone (CSS).
import type { CSSProperties } from 'react'

import { fmtTime } from '../client/look.ts'
import { metricsSections, type MetFact, type MetProject, type MetricsData } from '../client/metrics.ts'
import { LOAD_HISTORY } from '../client/system.ts'
import { t } from '../i18n/index.ts'
import type { FactoryProject } from './factory-parts.tsx'

const v = (o: Record<string, string>) => o as CSSProperties
// 0–1 each, the newest at the right end of a 30-sample width
const Spark = ({ xs }: { xs: number[] }) => (
  <svg
    className="spk"
    viewBox="0 0 60 16"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <line
      x1="0"
      y1="1"
      x2="60"
      y2="1"
    />
    <polyline
      points={xs
        .map(
          (x, i) =>
            `${(60 - (xs.length - 1 - i) * (60 / (LOAD_HISTORY - 1))).toFixed(1)},${(15 - Math.min(1, x) * 14).toFixed(1)}`,
        )
        .join(' ')}
    />
  </svg>
)
const Fact = ({ f }: { f: MetFact }) => (
  <span
    className={`mf${f.tone ? ` ${f.tone === 'zero' ? 'z' : f.tone}` : ''}`}
    style={v({ '--w': `${f.w ?? 0}ch` })}
    data-k={f.k}
  >
    {f.name && <span>{f.name}</span>}
    <b>{f.value}</b>
    {f.x && <i>{f.x}</i>}
    {f.meter !== undefined && (
      <span
        className="meter"
        style={v({ '--v': `${Math.round(f.meter * 100)}%` })}
      >
        <s />
      </span>
    )}
    {f.spark && <Spark xs={f.spark} />}
    {f.nx && <span className="nx">{f.nx}</span>}
  </span>
)

export interface MetricsModel {
  data: MetricsData
  projects: (FactoryProject & { pc: string })[]
  title: string
  pc?: string // the one project picked: its colour
  checks: Record<string, string | undefined> // by host, a check running on it
  settings?: () => void
  close: () => void
}
export function metricsPanel({ data, projects, title, pc, checks, settings, close }: MetricsModel) {
  const { metrics, routes, loads, at } = data
  const hosts = [...new Set(projects.map((p) => p.host))]
  const ps: MetProject[] = projects.flatMap((p) => {
    const m = metrics[p.host]?.find((x) => x.project === p.id)
    return m
      ? [
          {
            key: `${p.host}/${p.id}`,
            label: p.name,
            pc: p.pc,
            m,
            route: routes[p.host]?.find((x) => x.project === p.id),
            week: p.week,
            cap: p.config?.weekUsd,
          },
        ]
      : []
  })
  const sections = metricsSections(
    ps,
    hosts.map((h) => ({ name: h, hist: loads[h] ?? [], check: checks[h] })),
  )
  return (
    <div
      className="ff-met"
      role="dialog"
      aria-label={t('factory.met.open')}
      data-metrics
    >
      <div className="mh">
        <h4>
          {pc && (
            <i
              className="pc"
              style={v({ '--pc': pc })}
            />
          )}
          {title}
        </h4>
        {at > 0 && <span className="dt">{fmtTime(at)}</span>}
        <button
          className="x"
          aria-label={t('settings.close')}
          onClick={close}
        >
          ×
        </button>
      </div>
      <div className="mb">
        {!ps.length && <p className="dim">{t('factory.met.none')}</p>}
        {sections.map(
          (s) =>
            (s.rows.length > 0 || s.notes.length > 0) && (
              <section
                key={s.id}
                className="ms"
                data-sec={s.id}
                aria-label={t(`factory.met.${s.id}`)}
              >
                <h5>{t(`factory.met.${s.id}`)}</h5>
                {s.rows.map((r) => (
                  <div
                    key={r.key}
                    className={`mr${r.all ? ' tot' : ''}${s.id === 'host' ? ' hrow' : ''}${r.hot ? ' hot' : ''}`}
                  >
                    <span
                      className="rl"
                      style={r.pc ? v({ '--pc': r.pc }) : undefined}
                    >
                      {r.pc && <i className="pc" />}
                      {r.label}
                    </span>
                    <span className="mfs">
                      {r.facts.map((f) => (
                        <Fact
                          key={f.k}
                          f={f}
                        />
                      ))}
                      {r.hot && (
                        <span className="cause">
                          <span className="an HOT">HOT</span>
                          {r.hot}
                        </span>
                      )}
                    </span>
                  </div>
                ))}
                {s.notes.map((n, i) => (
                  <div
                    key={i}
                    className="mn"
                  >
                    {n.map((f) => (
                      <Fact
                        key={f.k}
                        f={f}
                      />
                    ))}
                  </div>
                ))}
              </section>
            ),
        )}
        {settings && (
          <section
            className="ms set"
            aria-label={t('factory.met.set')}
          >
            <h5>{t('factory.met.set')}</h5>
            <button
              className="sm"
              data-met-settings
              onClick={settings}
            >
              {t('factory.settings')}
            </button>
          </section>
        )}
      </div>
    </div>
  )
}
