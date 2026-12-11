/** @jsxImportSource react */
// ⚙ the Factory's numbers over the projects shown (client/metrics.ts, read by its useMetrics), then its
// settings. A popover at the top right; a drawer on a tablet, the whole screen on a phone (CSS).
import { useState, type CSSProperties } from 'react'

import { byteParts } from '../client/archive-rule.ts'
import { fmtTime } from '../client/look.ts'
import { metricsSections, type MetFact, type MetProject, type MetricsData } from '../client/metrics.ts'
import { cpuParts, procNames, procRows } from '../client/procs.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { HostLoad as HostLoadData } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import type { FactoryProject } from './factory-parts.tsx'
import { useHostProcs } from './procs.tsx'
import { HostLoad } from './ui/host-load.tsx'

const v = (o: Record<string, string>) => o as CSSProperties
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
  </span>
)

function HostMetricCard({
  host,
  hist,
  hot,
  call,
}: {
  host: string
  hist: HostLoadData[]
  hot?: string
  call?: WsClient['call']
}) {
  const [open, setOpen] = useState(false)
  const { p: procs } = useHostProcs(host, open)
  const h = state.hosts.find((x) => x.name === host)
  const top = procs ? procRows(procs, 'chats', 'mem', new Set(['own']), procNames(h)).filter((r) => r.depth === 0) : []
  return (
    <div className={`card tight fh-card${hot ? ' bad' : ''}`}>
      <div className="fh-top">
        <span className="fh-name">{host}</span>
        {hot && <span className="an-hot">HOT</span>}
        {hot && <span className="fh-check">{hot}</span>}
        <span className="grow" />
        {call && (
          <button
            type="button"
            className={`fh-btn${open ? ' on' : ''}`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('procs.list')} {open ? '▾' : '▸'}
          </button>
        )}
      </div>
      <HostLoad hist={hist} />
      {open && top.length > 0 && (
        <div className="fh-procs">
          <table>
            <tbody>
              {top.slice(0, 6).map((r) => {
                const [cv, cu] = cpuParts(r.cpu),
                  [mv, mu] = byteParts(r.rss)
                return (
                  <tr key={r.key}>
                    <td>{r.label}</td>
                    <td className="num">
                      <b>{cv}</b>
                      {cu}
                    </td>
                    <td className="num">
                      <b>{mv}</b> {mu}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

interface MetricsModel {
  data: MetricsData
  projects: (FactoryProject & { pc: string })[]
  title: string
  pc?: string // the one project picked: its colour
  checks: Record<string, string | undefined> // by host, a check running on it
  call?: WsClient['call']
  settings?: () => void
  close: () => void
}
export function metricsPanel({ data, projects, title, pc, checks, call, settings, close }: MetricsModel) {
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
          className="icon-btn"
          aria-label={t('settings.close')}
          onClick={close}
        >
          ×
        </button>
      </div>
      <div className="mb">
        {!ps.length && <p className="muted">{t('factory.met.none')}</p>}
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
                {s.id === 'host' ? (
                  <div className="ff-host">
                    {s.rows.map((r) =>
                      r.hist?.length ? (
                        <HostMetricCard
                          key={r.key}
                          host={r.label}
                          hist={r.hist}
                          hot={r.hot}
                          call={call}
                        />
                      ) : null,
                    )}
                  </div>
                ) : (
                  s.rows.map((r) => (
                    <div
                      key={r.key}
                      className={`mr${r.all ? ' tot' : ''}`}
                    >
                      <span
                        className="rl trunc"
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
                      </span>
                    </div>
                  ))
                )}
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
              className="btn sm"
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
