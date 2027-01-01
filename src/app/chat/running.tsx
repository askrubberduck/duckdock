/** @jsxImportSource react */
// The chat's running line: the session's live tasks (agents, commands) counted, opened to their output.
import { Fragment, useEffect, useRef, useState } from 'react'

import { notify } from '../../client/notices.ts'
import { GROUP, pollTask, runningOf, summary, tasksOf, type Detail, type RunLine } from '../../client/running.ts'
import { key, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Session } from '../../protocol.ts'
import { isPhone } from '../phone/phone.tsx'
import { copy } from '../tauri.ts'
import { LogView } from '../term/term.tsx'
import { Elapsed } from '../ui/elapsed.tsx'
import { Chev, Icon, type IconName } from '../ui/icons.tsx'
import { Popover } from '../ui/menu.tsx'
import { Confirm, IconButton } from '../ui/ui.tsx'

// An ended task's kind icon; the spinner says running, x failed.
const KIND_ICON: Record<RunLine['kind'], IconName> = {
  bash: 'terminal',
  script: 'play',
}

// What runs in the open chat, one line above its composer while anything does (client/running.ts summary). It opens
// the tasks popover: by kind, then the ended ones folded; a picked row opens under itself to its command, output tail
// (polled every 2 s while it runs, then till it settles), Copy and Stop. Run scripts are not chat: the dock
// shows them. The chat's children are on its children chip (children.tsx).
export function RunningStrip({
  client,
  host,
  connected,
  session,
}: {
  client: Client
  host: string
  connected: boolean
  session: Session
}) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<string>()
  const [ended, setEnded] = useState(false)
  const [out, setOut] = useState<{ for: string; text: string }>()
  const strip = useRef<HTMLSpanElement>(null)
  const all = runningOf(session, [], state.inView.get(key(host, session.id))),
    sum = summary(all),
    { groups, ended: done, head } = tasksOf(session, all)
  const picked = [...groups.flatMap((g) => g.rows), ...done].find((x) => x.id === sel),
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
  const close = () => (setOpen(false), setSel(undefined))
  const stop = (id: string) =>
    client.call(host, 'session.stopTask', { session: session.id, task: id }).catch((e: Error) => notify(e))
  const text = out && task && out.for === task.id ? out.text : undefined
  const row = (x: Detail) => {
    const tk = x.task,
      status = tk?.status ?? 'running',
      from = tk?.startedAt ?? x.line?.startedAt,
      on = x === picked
    return (
      <Fragment key={x.id}>
        <div className="hrow">
          <button
            type="button"
            className={`btn ghost run-task${status === 'running' ? '' : ' ended'}`}
            aria-pressed={on}
            onClick={() => setSel(on ? undefined : x.id)}
          >
            <span className={`run-glyph${status === 'failed' ? ' err' : ''}`}>
              {status === 'running' ? (
                <span className="spin" />
              ) : (
                <Icon
                  name={status === 'failed' ? 'x' : KIND_ICON[x.kind]}
                  size={12}
                />
              )}
            </span>
            <span className="trunc">{x.text}</span>
            <span className="muted mono">
              {from !== undefined && (
                <Elapsed
                  from={from}
                  to={tk?.endedAt}
                />
              )}
            </span>
          </button>
          {tk && status === 'running' && (
            <span className="task-stop">
              <Confirm
                danger
                icon="x"
                label={t('tasks.stop')}
                act={() => stop(tk.id)}
              />
            </span>
          )}
        </div>
        {on && (
          <div className="task-detail">
            {tk?.command && (
              <div
                className="mono muted trunc"
                title={tk.command}
              >
                $ {tk.command}
              </div>
            )}
            {tk
              && (text?.trim() ? (
                <LogView
                  text={text}
                  rows={10}
                />
              ) : (
                <p className="muted">{text === undefined ? t('common.loading') : t('panel.noOutput')}</p>
              ))}
            <div className="spread">
              {tk && (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={!text}
                  onClick={() => text && copy(text)}
                >
                  {t('tasks.copy')}
                </button>
              )}
              {tk && status === 'running' && (
                <Confirm
                  danger
                  label={t('tasks.stop')}
                  act={() => stop(tk.id)}
                />
              )}
            </div>
          </div>
        )}
      </Fragment>
    )
  }
  return (
    <span
      ref={strip}
      className="run-strip"
      role="region"
      aria-label={t('tasks.title')}
    >
      {all.length > 0 && (
        <button
          type="button"
          className="run-line"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <span className="run-glyph">
            <span className="spin" />
          </span>
          <span className="run-text run-kinds trunc">{sum.text}</span>
          <span className="run-text run-total trunc">{sum.total}</span>
          {sum.since !== undefined && (
            <span className="run-time">
              <Elapsed from={sum.since} />
            </span>
          )}
          <span className="run-chev">›</span>
        </button>
      )}
      {open && (
        <Popover
          side="up"
          stretch
          anchor={(el) => {
            const at = strip.current ?? el
            const tray = isPhone() && at.closest('.tray')?.getBoundingClientRect()
            // a phone's strip shares its row: the whole composer, less the margins of phone.css's .pop
            return tray ? new DOMRect(tray.x + 8, tray.y, tray.width - 16, tray.height) : at.getBoundingClientRect()
          }}
          close={close}
          className="tasks-pop"
          role="dialog"
          aria-label={t('tasks.title')}
        >
          <div className="panel-head">
            <span className="hstack trunc">
              <b>{t('tasks.title')}</b>
              <span className="muted trunc">{head}</span>
            </span>
            <IconButton
              icon="x"
              label={`${t('settings.close')} (esc)`}
              onClick={close}
            />
          </div>
          {!groups.length && !done.length && <div className="muted px-3">{t('tasks.none')}</div>}
          {groups.map((g) => (
            <Fragment key={g.kind}>
              <div className="rail-lbl">{t(GROUP[g.kind])}</div>
              {g.rows.map(row)}
            </Fragment>
          ))}
          {done.length > 0 && (
            <div>
              <button
                type="button"
                className="btn ghost sm"
                aria-expanded={ended}
                onClick={() => setEnded(!ended)}
              >
                <Chev /> {t('tasks.ended', { n: done.length })}
              </button>
            </div>
          )}
          {ended && done.map(row)}
        </Popover>
      )}
    </span>
  )
}
