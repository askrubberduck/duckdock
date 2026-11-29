import { useState, useRef, useEffect } from 'react'

import { waitPort } from '../../client/scope.ts'
import { msg, tail, ANSI } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type ScriptState, type WorkspaceId } from '../../protocol.ts'
import { LOAD_DELAY, run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type ScriptsModel = Pick<Nav, 'at' | 'view'> & { call: Client['call']; client: Client }
// The scripts tab: the workspace's scripts, their live output and logs, and run or stop.
export function useScripts(m: ScriptsModel) {
  const { at, call, client, view } = m
  const w = at?.w
  // Index 0 is setup, then list[i - 1].
  const [scriptIdx, setScriptIdx] = useState(0)
  const [scripts, setScripts] = useState<{ for: string; list: ScriptState[] | null; err: string } | null>(null)
  const [logs, setLogs] = useState<Record<string, string>>({})

  // Scripts of the selected workspace (its tab shows whether one failed). An untrusted project file etc. lists nothing;
  // the error shows instead.
  const scriptsKey = w ? `${at.h.name}/${w.id}` : ''
  const loadScripts = (host: string, ws: WorkspaceId) =>
    call(host, 'script.list', { workspace: ws }).then(
      (x) => setScripts({ for: `${host}/${ws}`, list: x.run, err: '' }),
      (e) => setScripts({ for: `${host}/${ws}`, list: [], err: msg(e) }),
    )
  const list = scripts?.for === scriptsKey ? scripts.list : null
  const scriptName = scriptIdx ? list?.[scriptIdx - 1]?.name : 'setup'
  const listRef = useRef(list)
  listRef.current = list
  // Live script output; the log fetched on selecting a script replaces what streamed in before it.
  useEffect(() => {
    setLogs({})
    setScriptIdx(0)
    if (!scriptsKey || !at || !w) return
    const host = at.h.name,
      ws = w.id
    const off = client.on((u) => {
      if ((u.type !== 'script' && u.type !== 'scriptExit') || u.host !== host || u.workspace !== ws) return
      if (u.type === 'scriptExit') return void loadScripts(host, ws)
      setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? '') + u.chunk.replace(ANSI, '')) }))
      // Started elsewhere (web app, another TUI): re-list so it shows as running and can be stopped.
      const l = listRef.current
      if (l && u.name !== 'setup' && u.name !== 'teardown' && !l.some((x) => x.name === u.name && x.running))
        void loadScripts(host, ws)
    })
    return off
  }, [scriptsKey])
  // The list: loaded while the scripts tab shows, not on every workspace picked.
  const scriptsShown = view === 'scripts'
  useEffect(() => {
    if (!scriptsKey || !scriptsShown || !at || !w) return
    const host = at.h.name,
      ws = w.id,
      timer = setTimeout(() => void loadScripts(host, ws), LOAD_DELAY)
    return () => clearTimeout(timer)
  }, [scriptsKey, scriptsShown])
  // A script picked in /tasks: its log, once the list has it (after the reset above).
  const [wantScript, setWantScript] = useState<string>()
  useEffect(() => {
    const i = list?.findIndex((s) => s.name === wantScript) ?? -1
    if (i >= 0) (setScriptIdx(i + 1), setWantScript(undefined))
  }, [list, wantScript])
  useEffect(() => {
    if (!scriptsKey || !scriptName || view !== 'scripts' || !at || !w) return
    let live = true
    const timer = setTimeout(
      () =>
        call(at.h.name, 'script.log', { workspace: w.id, name: scriptName }).then(
          (x) => live && setLogs((l) => ({ ...l, [scriptName]: tail(x.text.replace(ANSI, '')) })),
          () => {},
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [scriptsKey, scriptName, view])
  function script(restart: boolean) {
    const s = scriptIdx ? list?.[scriptIdx - 1] : w && { name: 'setup', running: w.setup?.state === 'running' }
    if (!s || !at || !w) return false
    const host = at.h.name,
      ws = w.id
    const m = s.running && !restart ? 'script.stop' : 'script.run'
    if (m === 'script.run') void waitPort(host, ws, s.name)
    void run(call(host, m, { workspace: ws, name: s.name }).then(() => loadScripts(host, ws)))
  }

  return { scriptIdx, setScriptIdx, scripts, logs, scriptsKey, list, scriptName, setWantScript, script }
}
export type Scripts = ReturnType<typeof useScripts>
