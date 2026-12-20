/** @jsxImportSource react */
// A project's lessons on the Factory line (factory.lessons): active, proposed (edited and approved here), retired.
import { useEffect, useState } from 'react'

import { msg } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { MAX_LESSON, type FactoryLesson, type ProjectId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err } from './settings-kit.tsx'
import { Empty } from './ui/ui.tsx'

type Act = (p: Promise<unknown>) => Promise<unknown>

// A proposed lesson's text to edit, then Approve (the edit with it) or Reject (factory.lesson).
export function lessonActs(
  client: WsClient,
  host: string,
  l: FactoryLesson,
  act: Act,
  text: string,
  setText: (v: string) => void,
  prim = (f: () => unknown) => f,
) {
  const edited = text.trim() !== l.text && text.trim()
  return (
    <div className="hrow flex-wrap gap-1">
      <input
        className="input grow"
        aria-label={t('factory.lessonText')}
        value={text}
        maxLength={MAX_LESSON}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="btn solid sm"
        disabled={!text.trim()}
        onClick={prim(
          () =>
            text.trim()
            && act(
              client.call(host, 'factory.lesson', {
                project: l.project,
                id: l.id,
                verdict: 'approve',
                ...(edited && { text: text.trim() }),
              }),
            ),
        )}
      >
        {t('factory.approve')}
      </button>
      <button
        className="btn sm"
        onClick={() => act(client.call(host, 'factory.lesson', { project: l.project, id: l.id, verdict: 'reject' }))}
      >
        {t('factory.reject')}
      </button>
    </div>
  )
}

// A project's lessons (factory.lessons), read while open: by state, each with its number and counts.
export function Lessons({
  client,
  host,
  project,
  tick,
  act,
  shown = false,
}: {
  client: WsClient
  host: string
  project: ProjectId
  tick: number
  act: Act
  shown?: boolean // open from the start: the screen's Lessons tab
}) {
  const [open, setOpen] = useState(shown)
  const [ls, setLs] = useState<FactoryLesson[]>([])
  const [err, setErr] = useState('')
  const [texts, setTexts] = useState<Record<number, string>>({})
  useEffect(() => {
    if (!open) return
    let live = true
    void client.call(host, 'factory.lessons', { project }).then(
      (r) => live && (setLs(r), setErr('')),
      (e) => live && setErr(msg(e)),
    )
    return () => void (live = false)
  }, [open, tick, host, project])
  const body = (
    <>
      <Err e={err} />
      {open && !ls.length && !err && <Empty>{t('factory.noLessons')}</Empty>}
      {(['active', 'proposed', 'retired'] as const).map(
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
                    <b className="mono">L{l.id}</b> {st !== 'proposed' && l.text}{' '}
                    <span className="muted">{t('factory.lessonCounts', { helped: l.helped, harmed: l.harmed })}</span>
                    {st === 'active' && (
                      <button
                        className="btn ghost sm"
                        onClick={() =>
                          act(client.call(host, 'factory.lesson', { project, id: l.id, verdict: 'retire' }))
                        }
                      >
                        {t('factory.retire')}
                      </button>
                    )}
                    {st === 'proposed'
                      && lessonActs(client, host, l, act, texts[l.id] ?? l.text, (v) =>
                        setTexts((m) => ({ ...m, [l.id]: v })),
                      )}
                  </div>
                ))}
            </div>
          ),
      )}
    </>
  )
  // the screen's Lessons tab: open, no fold
  return shown ? (
    <div className="vstack gap-3">{body}</div>
  ) : (
    <details
      className="vstack"
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="muted">{t('factory.lessons')}</summary>
      {body}
    </details>
  )
}
