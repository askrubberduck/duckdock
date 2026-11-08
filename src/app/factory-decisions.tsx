/** @jsxImportSource react */
// Factory › Decisions: the product's decision journal (factory.decisions), searched and by project.
import { useEffect, useState } from 'react'

import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import type { FactoryDecision } from '../protocol.ts'
import { pct } from './factory-parts.tsx'
import type { Client } from './modals.tsx'
import { Empty } from './ui/ui.tsx'

// The journal (factory.decisions) of the shown projects' hosts, newest first: searched (key, verdict, reason, the
// matter) and by project; each with who decided, why, the watch's answer and what came of it. Read while shown.
export function Decisions({
  client,
  projects,
  tick,
}: {
  client: Client
  projects: { host: string; id: string; name: string }[]
  tick: number
}) {
  const [q, setQ] = useState('')
  const [proj, setProj] = useState('') // host/project, "": all
  const [rows, setRows] = useState<{ host: string; d: FactoryDecision }[] | null>(null) // null: not read yet
  const hosts = [...new Set(projects.map((p) => p.host))].filter((h) => !proj || proj.startsWith(`${h}/`))
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () =>
        void Promise.all(
          hosts.map((h) =>
            client
              .call(h, 'factory.decisions', {
                ...(q.trim() && { query: q.trim() }),
                ...(proj && { project: asProjectId(proj.slice(h.length + 1)) }), // its own host/project key's
              })
              .then(
                (ds) => ds.map((d) => ({ host: h, d })),
                () => [],
              ),
          ),
        ).then((r) => live && setRows(r.flat().sort((a, b) => b.d.ts - a.d.ts))),
      200,
    ) // typing: one call once it stops
    return () => void ((live = false), clearTimeout(timer))
  }, [q, proj, tick, hosts.join()])
  const nameOf = (host: string, id: string) => projects.find((p) => p.host === host && p.id === id)?.name ?? id
  return (
    <>
      <div className="fac-jsearch">
        <input
          aria-label={t('factory.searchDecisions')}
          placeholder={t('factory.searchDecisions')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          aria-label={t('work.project')}
          value={proj}
          onChange={(e) => setProj(e.target.value)}
        >
          <option value="">{t('factory.allProjects')}</option>
          {projects.map((p) => (
            <option
              key={`${p.host}/${p.id}`}
              value={`${p.host}/${p.id}`}
            >
              {p.name} · {p.host}
            </option>
          ))}
        </select>
      </div>
      <div className="fac-body fac-journal">
        {rows && !rows.length && <Empty>{t('factory.noDecisions')}</Empty>}
        {rows?.map(({ host, d }) => (
          <div
            key={`${host}/${d.id}`}
            id={`fac-dec-${host}-${d.id}`}
            data-journal={d.id}
            className="fac-jr"
          >
            <div>
              <span className="fac-lab">
                {nameOf(host, d.project)} #{d.id}
              </span>
              <div className="dim small">
                {new Date(d.ts).toLocaleString()} · {t(`factory.subject.${d.subject}`)}
              </div>
            </div>
            <div>
              <div>
                <b className="mono">{d.key}</b>: <b>{d.verdict ?? '…'}</b>{' '}
                <span className="dim">{d.by === 'human' ? t('factory.human') : d.by.replace(/^product:/, '')}</span>
                {d.revises && (
                  <>
                    {' '}
                    <a
                      className="link small"
                      href={`#fac-dec-${host}-${d.revises}`}
                    >
                      {t('factory.revises', { id: d.revises })}
                    </a>
                  </>
                )}
              </div>
              {d.reason && <div className="dim">{d.reason}</div>}
              {d.text && <pre className="small">{d.text}</pre>}
            </div>
            <div className="w">
              <span className={`badge fac-out-${d.outcome}`}>{t(`factory.outcome.${d.outcome}`)}</span>
              {d.watch && <div className="dim small">{watchLine(d)}</div>}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

export const watchLine = (d: FactoryDecision) =>
  d.watch
  && t('factory.watchSaid', {
    answer: d.watch.answer,
    p: pct(d.watch.p),
    point: t(`factory.point.${d.watch.point as 'journal' | 'goal' | 'limits' | 'loop'}`),
    reason: d.watch.reason,
  })
