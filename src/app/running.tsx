/** @jsxImportSource react */
// The chat's running strip: the session's live tasks (agents, commands, scripts), opened to their output.
import { useEffect, useState } from 'react'

import { detailId, detailsOf, pollTask, runningOf, strip, type RunLine } from '../client/running.ts'
import { key, lastLines, notifyError, state } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'
import { Confirm } from './ui/ui.tsx'

// A task's kind icon, in place of running.ts's text glyph (the TUI's); the spinner only says running, x failed.
const KIND_ICON: Record<RunLine['kind'], IconName> = { agent: 'sparkles', bash: 'terminal', script: 'play' }

const TaskState = ({
  status,
  kind,
}: {
  status: 'running' | 'completed' | 'failed' | 'stopped'
  kind: RunLine['kind']
}) => (
  <>
    <span className={`run-glyph${status === 'failed' ? ' err' : ''}`}>
      {status === 'running' ? (
        <span className="spin" />
      ) : (
        <Icon
          name={status === 'failed' ? 'x' : KIND_ICON[kind]}
          size={12}
        />
      )}
    </span>
    <span className={status === 'running' ? 'ok' : status === 'failed' ? 'err' : 'dim'}>{t(`tasks.${status}`)}</span>
  </>
)

// What runs in the open chat, above its composer while anything does (client/running.ts). A line opens the tasks
// popover at it: the chat's background tasks, the picked one's output tail (polled every 2 s while it runs, then till it settles) and Stop
// for a running one, then the agents running in the turn. Run scripts are not chat: the dock and the status bar show them.
export function RunningStrip({
  client,
  host,
  connected,
  session,
  events,
}: {
  client: Client
  host: string
  connected: boolean
  session: Session
  events: SessionEvent[]
}) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<string>()
  const [out, setOut] = useState<{ for: string; text: string }>()
  const all = runningOf(session, events, [], state.inView.get(key(host, session.id))),
    { lines, more } = strip(all),
    items = detailsOf(session, all)
  const picked = items.find((x) => x.id === sel) ?? items[0],
    task = picked?.task
  useEffect(() => {
    if (!open || !task || !connected) return
    const id = task.id
    return pollTask(
      task,
      () => client.call(host, 'session.taskOutput', { session: session.id, task: id }).then((r) => r.text),
      (text) => setOut({ for: id, text }),
    )
  }, [open, host, connected, session.id, task?.id, task?.status, task?.outputRev])
  if (!all.length && !open) return null
  const stop = (id: string) =>
    client.call(host, 'session.stopTask', { session: session.id, task: id }).catch((e: Error) => notifyError(e))
  const pick = (x: RunLine) => (setSel(detailId(x)), setOpen(true))
  return (
    <span
      className="run-strip"
      role="region"
      aria-label={t('tasks.title')}
    >
      {lines.map((x, i) => (
        <button
          type="button"
          key={i}
          className={`ghost run-line ${x.kind}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => pick(x)}
        >
          <span className="run-glyph">
            <span className="spin" />
          </span>
          <span className="run-glyph">
            <Icon
              name={KIND_ICON[x.kind]}
              size={12}
            />
          </span>
          <span className="run-text">
            {x.text.slice(2)}
            {x.startedAt !== undefined && (
              <>
                {' '}
                · <Elapsed from={x.startedAt} />
              </>
            )}
          </span>
          {!i && <span className="dim small">{t('run.openClick')}</span>}
        </button>
      ))}
      {more > 0 && (
        <button
          type="button"
          className="ghost run-line dim"
          onClick={() => pick(all[3]!)}
        >
          {t('run.more', { n: more })}
        </button>
      )}
      {open && (
        <Popover
          side="up"
          anchor={(el) => el.parentElement!.getBoundingClientRect()}
          close={() => setOpen(false)}
          className="usage-pop tasks-pop"
          role="dialog"
          aria-label={t('tasks.title')}
        >
          <div className="usage-pop-head">
            <b>{t('tasks.title')}</b>
          </div>
          {!items.length && <div className="dim">{t('tasks.none')}</div>}
          {items.map(({ id, task: x, line }) =>
            x ? (
              <button
                type="button"
                key={id}
                className="ghost task-row"
                aria-pressed={x === task}
                onClick={() => setSel(id)}
              >
                <TaskState
                  status={x.status}
                  kind={x.kind}
                />
                <span className="dim">{t(`tasks.${x.kind}`)}</span>
                <span className="task-desc">
                  {(x.name ?? x.agentType) && <span className="agent-name">{x.name ?? x.agentType} · </span>}
                  {x.description}
                </span>
                <span className="dim mono">
                  <Elapsed
                    from={x.startedAt}
                    to={x.endedAt}
                  />
                </span>
              </button>
            ) : (
              line && (
                // an agent in the turn: its step, no output to show
                <button
                  type="button"
                  key={id}
                  className="ghost task-row"
                  aria-pressed={line === picked?.line}
                  onClick={() => setSel(id)}
                >
                  <TaskState
                    status="running"
                    kind="agent"
                  />
                  <span className="dim">{t('tasks.agent')}</span>
                  <span className="task-desc">{line.text.slice(2)}</span>
                  <span />
                </button>
              )
            ),
          )}
          {task?.command && (
            <div
              className="task-cmd mono dim"
              title={task.command}
            >
              $ {task.command}
            </div>
          )}
          {task && (
            <pre className="log task-out">
              {out?.for === task.id ? lastLines(out.text) || t('panel.noOutput') : t('common.loading')}
            </pre>
          )}
          {task?.status === 'running' && (
            <div className="usage-pop-head">
              <span className="grow" />
              <Confirm
                danger
                label={t('tasks.stop')}
                act={() => stop(task.id)}
              />
            </div>
          )}
        </Popover>
      )}
    </span>
  )
}
