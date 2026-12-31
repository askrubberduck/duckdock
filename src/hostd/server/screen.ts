// hostd's handlers of a workspace's screen (server/server.ts): its viewers', and its agents' (the MCP tools screen_*).
import { planning } from '../../agents.ts'
import { type DeviceAsk, HostError, type ScreenAgents, type Session } from '../../protocol.ts'
import type { createScreens } from '../screens/screens.ts'
import type { End } from '../splice.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

export const screenHandlers = (o: {
  screens: ReturnType<typeof createScreens>
  raw: (s: Sock) => End
  on: () => boolean // the screen's switch
  agents: () => ScreenAgents
  caller: (token: string) => Session
  reads: (s: Session) => boolean // a chat that changes nothing
  clean: <T>(s: Session, v: T) => T // the secrets go out
  ask: (s: Session, tool: string, input: DeviceAsk) => Promise<string | undefined> // the human's answer (sessions hostAsk)
}) => {
  const { screens } = o
  const agent = (token: string) => {
    const s = o.caller(token)
    if (!o.on()) throw new HostError('refused', 'the screen is off: the human turns it on in Settings, Screen')
    if (o.agents() === 'off')
      throw new HostError(
        'refused',
        'agents do not see the screen on this host: the human allows it in Settings, Screen',
      )
    return s
  }
  const actor = (token: string) => {
    const s = agent(token)
    if (o.reads(s)) throw new HostError('refused', 'a chat that only reads does not act on the screen')
    if (o.agents() === 'look')
      throw new HostError(
        'refused',
        'agents only look at the screen on this host: the human allows acts in Settings, Screen',
      )
    if (planning(s))
      throw new HostError('refused', 'this chat is in plan mode: it only looks at the screen. Put the act in the plan')
    return s
  }
  // On a device each call waits for the human, in every permission mode: it may be their own phone.
  const asks =
    (token: string, s: Session, tool: string, { ref: _, ...p }: { description: string; ref?: string }) =>
    async (device: string, element?: string) => {
      const no = await o.ask(s, tool, o.clean(s, { ...p, device, ...(element && { element }) }))
      if (no) throw new HostError('refused', no)
      actor(token) // plan mode may be on since
    }
  return {
    'screen.attach': async (p, s) => {
      const run = await screens.attach(p) // first: a refusal leaves s an RPC connection
      run(o.raw(s))
      return {}
    },
    'screen.clear': screens.clear,
    'screen.devices': screens.devices,
    'screen.profiles': screens.profiles,
    'screen.look': ({ token, ...p }) => {
      const s = agent(token)
      return screens.look({ ...p, workspace: s.workspace.id, by: s.id }, (v) => o.clean(s, v))
    },
    'screen.logs': ({ token, ...p }) => {
      const s = agent(token)
      return screens.logs({ ...p, workspace: s.workspace.id, by: s.id }, (v) => o.clean(s, v))
    },
    'screen.open': async ({ token, description, device, ...p }) => {
      const s = actor(token),
        ask = device && asks(token, s, 'device_open', { description, ...p })
      return o.clean(s, await screens.open({ ...p, ...(ask && { ask }), workspace: s.workspace.id, by: s.id }))
    },
    'screen.act': async ({ token, description, device, ...p }) => {
      const s = actor(token),
        ask = device && asks(token, s, 'device_act', { description, ...p })
      return o.clean(s, await screens.act({ ...p, ...(ask && { ask }), workspace: s.workspace.id, by: s.id }))
    },
  } satisfies Partial<Handlers>
}
