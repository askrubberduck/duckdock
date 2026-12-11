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
import { IconButton } from './ui/ui.tsx'

const v = (o: Record<string, string>) => o as CSSProperties
// A fact: its name and value, mono and tabular, its least width so a value that changes moves nothing; zero dims, an
// escape or a closed PR an error, a hot host a warning. No accent: nothing here needs the human.
const Fact = ({ f }: { f: MetFact }) => (
  <span
    className={`hstack gap-1 meta${f.tone === 'warn' ? ' warn' : ''}`}
    style={{ minWidth: `${f.w ?? 0}ch` }}
    data-k={f.k}
  >
    {f.name && <span>{f.name}</span>}
    <b className={f.tone === 'bad' ? 'err' : f.tone === 'zero' || f.tone === 'warn' ? undefined : 'ink'}>{f.value}</b>
    {f.x && <span className="faint">{f.x}</span>}
    {f.meter !== undefined && (
      <span className="meter">
        <i style={{ width: `${Math.round(f.meter * 100)}%` }} />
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
    <div className={`card tight${hot ? ' bad' : ''}`}>
      <div className="hrow flex-wrap">
        <span className={`mono strong${hot ? ' err' : ''}`}>{host}</span>
        {hot && <span className="badge warn line">HOT</span>}
        {hot && <span className="meta">{hot}</span>}
        <span className="grow" />
        {call && (
          <button
            type="button"
            className="btn ghost sm"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('procs.list')} {open ? '▾' : '▸'}
          </button>
        )}
      </div>
      <HostLoad hist={hist} />
      {open && top.length > 0 && (
        <div>
          <table className="table">
            <tbody>
              {top.slice(0, 6).map((r) => {
                const [cv, cu] = cpuParts(r.cpu),
                  [mv, mu] = byteParts(r.rss)
                return (
                  <tr key={r.key}>
                    <td>{r.label}</td>
                    <td className="num">
                      <b className="ink">{cv}</b>
                      {cu}
                    </td>
                    <td className="num">
                      <b className="ink">{mv}</b> {mu}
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
      className="inspector ff-met"
      role="dialog"
      aria-label={t('factory.met.open')}
      data-metrics
    >
      <div className="insp-head">
        <b className="hstack gap-2 grow">
          {pc && (
            <i
              className="pc"
              style={v({ '--pc': pc })}
            />
          )}
          {title}
        </b>
        {at > 0 && <span className="meta">{fmtTime(at)}</span>}
        <IconButton
          icon="x"
          label={t('settings.close')}
          onClick={close}
        />
      </div>
      <div className="insp-body">
        {!ps.length && <span className="muted">{t('factory.met.none')}</span>}
        {sections.map(
          (s) =>
            (s.rows.length > 0 || s.notes.length > 0) && (
              <section
                key={s.id}
                className="vstack gap-1"
                data-sec={s.id}
                aria-label={t(`factory.met.${s.id}`)}
              >
                <div className="section-label">{t(`factory.met.${s.id}`)}</div>
                {s.id === 'host' ? (
                  <div className="vstack">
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
                      className={`line-row dense items-baseline${r.all ? ' muted' : ''}`}
                      data-all={r.all || undefined}
                    >
                      <span
                        className="hstack gap-2 mono trunc"
                        style={r.pc ? v({ '--pc': r.pc }) : undefined}
                      >
                        {r.pc && <i className="pc" />}
                        {r.label}
                      </span>
                      <span className="hstack flex-wrap gap-3 justify-end">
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
                    className="hstack flex-wrap gap-3"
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
            className="vstack gap-1 items-start"
            aria-label={t('factory.met.set')}
          >
            <div className="section-label">{t('factory.met.set')}</div>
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
