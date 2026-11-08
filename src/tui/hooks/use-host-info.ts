import { useState, useEffect } from 'react'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { msg, loadUpdates } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type AgentUsage, type HostSystem, type Result, type Style, isV1 } from '../../protocol.ts'
import { type Nav } from './use-nav.ts'

type HostInfoModel = Pick<Nav, 'cur' | 'pop'> & { call: Client['call']; client: Client }
// The chat's agent's plan limits, and the host popup's machine, missing tools and writing style.
export function useHostInfo(m: HostInfoModel) {
  const { call, client, cur, pop } = m
  // Plan limits of the chat's agent ("host/agent"), for the status bar: fetched on switching chats (hostd
  // caches 60 s), kept live by usage notifications.
  const [usage, setUsage] = useState<Record<string, AgentUsage>>({})
  const uKey = cur && `${cur.host.name}/${cur.session.agent}`
  useEffect(() => {
    if (!cur) return
    let live = true
    call(cur.host.name, 'agent.usage', { agent: cur.session.agent }).then(
      (u) => live && setUsage((m) => ({ ...m, [uKey!]: u })),
      () => {},
    )
    return () => void (live = false)
  }, [uKey])
  // H's popup: host.system, again every 5 s while open.
  const [sys, setSys] = useState<{ host: string; s?: HostSystem; err?: string } | null>(null)
  const [missing, setMissing] = useState<{ host: string; tools: string[]; st: Result<'host.status'> } | null>(null) // the host popup's install and update rows
  const [style, setStyle] = useState<{ host: string; v: Style } | null>(null) // the host popup's writing style row
  const sysHost = pop?.k === 'menu' && pop.kind === 'host' ? pop.host : undefined
  useEffect(() => {
    if (!sysHost) return void setSys(null)
    let on = true
    const load = () =>
      call(sysHost, 'host.system', {}).then(
        (s) => on && setSys({ host: sysHost, s }),
        (e) => on && setSys({ host: sysHost, err: msg(e) }),
      )
    void load()
    const id = setInterval(load, 5000)
    void call(sysHost, 'host.status', {}).then(
      (st) =>
        on
        && setMissing({
          host: sysHost,
          st,
          tools: Object.keys(st.tools).filter(
            (x) =>
              !st.tools[x as keyof typeof st.tools]
              || (isAgent(x) && AGENT_TRAITS[x].needsV2 && isV1(st.tools[x]?.version)),
          ),
        }),
      () => {},
    )
    void loadUpdates(client, sysHost)
    void call(sysHost, 'settings.get', {}).then(
      (v) => on && setStyle({ host: sysHost, v: v.host.style ?? 'askrubberduck' }),
      () => {},
    )
    return () => ((on = false), clearInterval(id))
  }, [sysHost])
  useEffect(
    () => client.on((u) => void (u.type === 'usage' && setUsage((m) => ({ ...m, [`${u.host}/${u.agent}`]: u.usage })))),
    [],
  )

  return { usage, setUsage, uKey, sys, missing, style, setStyle }
}
export type HostInfo = ReturnType<typeof useHostInfo>
