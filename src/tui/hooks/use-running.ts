import { useState, useEffect } from 'react'

import { runningSubs } from '../../client/children.ts'
import { readLabs } from '../../client/prefs.ts'
import { runningOf, tasksOf, pollTask, type Detail } from '../../client/running.ts'
import { readScripts, useScriptList } from '../../client/scripts.ts'
import { state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type Chat } from './use-chat.ts'
import { type Nav } from './use-nav.ts'

// A /tasks row's id: a task's, or the ended ones' fold
export const rowId = (x: Detail | 'fold') => (x === 'fold' ? x : x.id)

type RunningModel = Pick<Nav, 'at' | 'cur' | 'pop' | 'setPop'> & Pick<Chat, 'evs'> & { call: Client['call'] }
// What runs in the open chat (its strip and /tasks), and the selected task's output.
export function useRunning(m: RunningModel) {
  const { at, call, cur, evs, pop, setPop } = m
  const w = at?.w
  // The open chat's workspace's running run scripts: re-listed as hostd's count of them changes.
  const runKey = cur && at && w?.running && cur.session.workspace.id === w.id ? `${at.h.name}/${w.id}/${w.running}` : ''
  useEffect(() => {
    if (runKey) void readScripts(call, at!.h.name, w!.id).catch(() => {})
  }, [runKey])
  // a down host's strip runs nothing: its last list is not what runs now
  const listed = useScriptList(at?.h.connected ? at.h.name : undefined, w?.id)?.v
  const runNames = (runKey && listed?.filter((s) => s.running)) || []
  // What runs in the open chat: the line above its composer; ↓ (an empty composer) or a click opens /tasks.
  const runLines = cur
    ? runningOf(
        cur.session,
        evs ?? [],
        runNames,
        state.inView.get(cur.key),
        runningSubs(cur.host, cur.session.id),
        readLabs().includes('subagents') ? { host: cur.host.name } : undefined,
      )
    : []
  const { groups, ended, head } = cur ? tasksOf(cur.session, runLines) : { groups: [], ended: [], head: '' }
  const tp = pop?.k === 'tasks' ? pop : undefined
  // /tasks' rows as ↑↓ walks them: what runs by kind, the ended ones' fold, then those when it is open
  const taskRows: (Detail | 'fold')[] = [
    ...groups.flatMap((g) => g.rows),
    ...(ended.length ? ['fold' as const] : []),
    ...(tp?.ended ? ended : []),
  ]
  const openRun = () => setPop({ k: 'tasks' })
  // taskIdx: the selected row's place, the first when its row is gone; sel: that row (x stops it); task: the opened
  // row's, its output polled every 2 s while it shows and runs, then till it settles (a built-in subagent's opens to
  // its steps instead).
  const taskIdx = Math.max(
      0,
      taskRows.findIndex((x) => rowId(x) === tp?.at),
    ),
    row = tp && taskRows[taskIdx],
    sel = row === 'fold' ? undefined : row,
    opened = tp?.open ? taskRows.find((x): x is Detail => x !== 'fold' && x.id === tp.open) : undefined,
    task = opened?.line?.native ? undefined : opened?.task,
    runScript = sel?.line?.script
  const taskKey = task && cur ? `${cur.host.name}/${cur.session.id}/${task.id}` : ''
  const connected = !!cur?.host.connected
  const [taskOut, setTaskOut] = useState<{ for: string; text: string }>()
  useEffect(() => {
    if (!taskKey || !cur || !task || !connected) return
    const host = cur.host.name,
      session = cur.session.id,
      id = task.id
    return pollTask(
      task,
      () => call(host, 'session.taskOutput', { session, task: id }).then((r) => r.text),
      (text) => setTaskOut({ for: taskKey, text }),
    )
  }, [taskKey, task?.status, task?.outputRev, connected])

  return { runLines, taskRows, taskIdx, ended, head, openRun, sel, task, runScript, taskKey, taskOut }
}
export type Running = ReturnType<typeof useRunning>
