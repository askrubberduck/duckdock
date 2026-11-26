import { useState, useEffect } from 'react'

import { runningOf, detailsOf, pollTask, type RunLine, detailId } from '../../client/running.ts'
import { state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type ScriptState } from '../../protocol.ts'
import { type Chat } from './use-chat.ts'
import { type Nav } from './use-nav.ts'

type RunningModel = Pick<Nav, 'at' | 'cur' | 'pop' | 'setPop'> & Pick<Chat, 'evs'> & { call: Client['call'] }
// What runs in the open chat (its strip and /tasks), and the selected task's output.
export function useRunning(m: RunningModel) {
  const { at, call, cur, evs, pop, setPop } = m
  const w = at?.w
  // The open chat's workspace's running run scripts: re-listed as hostd's count of them changes.
  const [runScripts, setRunScripts] = useState<{ for: string; list: ScriptState[] }>()
  const runKey = cur && at && w?.running && cur.session.workspace.id === w.id ? `${at.h.name}/${w.id}/${w.running}` : ''
  useEffect(() => {
    if (!runKey) return
    void call(at!.h.name, 'script.list', { workspace: w!.id }).then(
      (x) => setRunScripts({ for: runKey, list: x.run.filter((s) => s.running) }),
      () => {},
    )
  }, [runKey])
  const runNames = runScripts?.for === runKey && runKey ? runScripts.list : []
  // What runs in the open chat: the strip above its composer; ↓ (an empty composer) or a click opens /tasks, at that line.
  const runLines = cur ? runningOf(cur.session, evs ?? [], runNames, Date.now(), state.inView.get(cur.key)) : []
  const details = cur ? detailsOf(cur.session, runLines) : []
  const openRun = (x?: RunLine) =>
    setPop({ k: 'tasks', idx: Math.max(0, x ? details.findIndex((d) => d.id === detailId(x)) : 0) })
  // The tasks popup's selected task output, polled every 2 s while it shows and runs, then till it settles.
  const detail = pop?.k === 'tasks' ? details[pop.idx] : undefined,
    task = detail?.task,
    runScript = detail?.line?.script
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

  return { runLines, details, openRun, task, runScript, taskKey, taskOut }
}
export type Running = ReturnType<typeof useRunning>
