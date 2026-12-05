/** @jsxImportSource react */
// The chat's running line: the session's live tasks (agents, commands) counted, opened to their output.
import { Fragment, useEffect, useRef, useState } from 'react'

import { GROUP, pollTask, runningOf, summary, tasksOf, type Detail, type RunLine } from '../client/running.ts'
import { key, notify, notifyError, state } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { openTool } from './chat.tsx'
import { lab } from './models.tsx'
import { copy } from './tauri.ts'
import { LogView } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { AgentGlyph, Icon, type IconName } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'
import { Confirm, IconButton } from './ui/ui.tsx'

// An ended task's kind icon; the spinner says running, x failed.
const KIND_ICON: Record<RunLine['kind'], IconName> = {
  sub: 'messageSquare',
  agent: 'sparkles',
  bash: 'terminal',
  script: 'play',
}

// What runs in the open chat, one line above its composer while anything does (client/running.ts summary). It opens
// the tasks popover: by kind, then the ended ones folded; a picked row opens under itself to its command, output tail
// (polled every 2 s while it runs, then till it settles), Copy and Stop, or an agent of the turn to its step and Show
// in chat. Run scripts are not chat: the dock and the status bar show them.
export function RunningStrip({
  client,
  host,
  connected,
  session,
  events,
  subs,
  openSub,
  openNative,
}: {
  client: Client
  host: string
  connected: boolean
  session: Session
  events: SessionEvent[]
  subs?: Session[] // runningSubs
  openSub?: (s: Session) => void
  openNative?: (call: string) => void // a built-in subagent's pane (Labs' subagents)
}) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<string>()
  const [ended, setEnded] = useState(false)
  const [out, setOut] = useState<{ for: string; text: string }>()
  const strip = useRef<HTMLSpanElement>(null)
  const all = runningOf(
      session,
      events,
      [],
      state.inView.get(key(host, session.id)),
      subs,
      lab('subagents') ? { host } : undefined,
    ),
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
    client.call(host, 'session.stopTask', { session: session.id, task: id }).catch((e: Error) => notifyError(e))
  const text = out && task && out.for === task.id ? out.text : undefined
  const row = (x: Detail) => {
    const tk = x.task,
      status = tk?.status ?? 'running',
      who = tk && (tk.name ?? tk.agentType),
      from = tk?.startedAt ?? x.line?.startedAt,
      on = x === picked
    return (
      <Fragment key={x.id}>
        <div className="task-line">
          <button
            type="button"
            className={`ghost task-row${status === 'running' ? '' : ' ended'}`}
            aria-pressed={on}
            onClick={() => {
              const l = x.line
              if (l?.sub) (close(), openSub?.(l.sub))
              else if (l?.native && l.call && openNative) (close(), openNative(l.call))
              else setSel(on ? undefined : x.id)
            }}
          >
            <span className={`run-glyph${status === 'failed' ? ' err' : ''}`}>
              {x.line?.sub || (x.line?.native && status === 'running') ? (
                <AgentGlyph
                  agent={x.line.sub?.agent ?? session.agent}
                  size={12}
                />
              ) : status === 'running' ? (
                <span className="spin" />
              ) : (
                <Icon
                  name={status === 'failed' ? 'x' : KIND_ICON[x.kind]}
                  size={12}
                />
              )}
            </span>
            <span className="task-desc trunc">
              {tk && !x.line?.native ? (
                <>
                  {who && <span className="agent-name">{who} · </span>}
                  {tk.description}
                </>
              ) : (
                x.line?.text
              )}
              {x.line?.step && <span className="dim"> · {x.line.step}</span>}
            </span>
            <span className="dim mono">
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
                className="task-cmd mono dim trunc"
                title={tk.command}
              >
                $ {tk.command}
              </div>
            )}
            {tk ? (
              text?.trim() ? (
                <LogView
                  text={text}
                  rows={10}
                />
              ) : (
                <p className="dim small">{text === undefined ? t('common.loading') : t('panel.noOutput')}</p>
              )
            ) : (
              x.line?.step && <span className="dim">{x.line.step}</span>
            )}
            <div className="usage-pop-head">
              {tk && (
                <button
                  type="button"
                  className="ghost small"
                  disabled={!text}
                  onClick={() => text && copy(text)}
                >
                  {t('tasks.copy')}
                </button>
              )}
              {!tk && x.line?.call && (
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => openTool(key(host, session.id), { tool: x.line?.call }) || notify(t('sub.notLoaded'))}
                >
                  {t('sub.show')}
                </button>
              )}
              <span className="grow" />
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
          className="ghost run-line"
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
          anchor={(el) => (strip.current ?? el).getBoundingClientRect()}
          close={close}
          className="usage-pop tasks-pop"
          role="dialog"
          aria-label={t('tasks.title')}
        >
          <div className="usage-pop-head">
            <b>{t('tasks.title')}</b>
            <span className="dim">{head}</span>
            <span className="grow" />
            <IconButton
              icon="x"
              label={`${t('settings.close')} (esc)`}
              onClick={close}
            />
          </div>
          {!groups.length && !done.length && <div className="dim">{t('tasks.none')}</div>}
          {groups.map((g) => (
            <Fragment key={g.kind}>
              <div className="task-group">{t(GROUP[g.kind])}</div>
              {g.rows.map(row)}
            </Fragment>
          ))}
          {done.length > 0 && (
            <button
              type="button"
              className="ghost task-fold"
              aria-expanded={ended}
              onClick={() => setEnded(!ended)}
            >
              {ended ? '▾' : '▸'} {t('tasks.ended', { n: done.length })}
            </button>
          )}
          {ended && done.map(row)}
        </Popover>
      )}
    </span>
  )
}
