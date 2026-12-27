/** @jsxImportSource react */
// A project's lessons on the Factory line (factory.lessons): active, retired.
import { useEffect, useState } from 'react'

import { msg } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { MAX_LESSONS, type FactoryLesson, type ProjectId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err } from './settings-kit.tsx'
import { Empty } from './ui/ui.tsx'

type Act = (p: Promise<unknown>) => Promise<unknown>

// A project's lessons (factory.lessons), the screen's Lessons tab: by state, each with its number and counts.
export function Lessons({
  client,
  host,
  project,
  act,
}: {
  client: WsClient
  host: string
  project: ProjectId
  act: Act
}) {
  const [ls, setLs] = useState<FactoryLesson[]>([])
  const [err, setErr] = useState('')
  const [n, again] = useState(0) // read again after a retire
  useEffect(() => {
    let live = true
    void client.call(host, 'factory.lessons', { project }).then(
      (r) => live && (setLs(r), setErr('')),
      (e) => live && setErr(msg(e)),
    )
    return () => void (live = false)
  }, [n, host, project])
  return (
    <div className="vstack gap-3">
      <Err e={err} />
      {!ls.length && !err && <Empty>{t('factory.noLessons')}</Empty>}
      {(['active', 'retired'] as const).map(
        (st) =>
          ls.some((l) => l.state === st) && (
            <div
              key={st}
              className="vstack"
              data-lessons={st}
            >
              <div className="section-label">{t(`factory.lessonState.${st}`)}</div>
              {ls
                .filter((l) => l.state === st)
                .map((l) => (
                  <div
                    key={l.id}
                    data-lesson={l.id}
                    className={`hrow flex-wrap${st === 'retired' ? ' muted' : ''}`}
                  >
                    <b className="mono">L{l.id}</b> {l.text}{' '}
                    <span className="muted">{t('factory.lessonCounts', { helped: l.helped, harmed: l.harmed })}</span>
                    {l.cut && <span className="warn">{t('factory.lessonCut', { n: MAX_LESSONS })}</span>}
                    {st === 'active' && (
                      <button
                        className="btn ghost sm"
                        onClick={() =>
                          void act(client.call(host, 'factory.lesson', { project, id: l.id, verdict: 'retire' })).then(
                            () => again((x) => x + 1),
                          )
                        }
                      >
                        {t('factory.retire')}
                      </button>
                    )}
                  </div>
                ))}
            </div>
          ),
      )}
    </div>
  )
}
