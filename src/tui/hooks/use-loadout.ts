import { useState, useEffect } from 'react'

import { type Slot, handOff, modelLabel, switchBy } from '../../client/models.ts'
import { readLoadout, PREFS, watchLoadout, readNotify, readLabs, readStatusLine } from '../../client/prefs.ts'
import { modelsOf } from '../../client/scope.ts'
import { key, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type AgentKind, type ProjectId } from '../../protocol.ts'
import { type Pop, type FormPop } from '../items/pop.ts'
import { wsChoices, run } from '../nav.ts'
import { type Nav } from './use-nav.ts'
import { type Title } from './use-title.ts'

type LoadoutModel = Pick<Title, 'bell'>
  & Pick<Nav, 'cur' | 'pickChat' | 'popRef' | 'setPop'> & { call: Client['call']; logActivity: (line: string) => void }
// The loadout and the models menu's picks: a chat's model (a fresh fork's agent too), or the new-chat form's.
export function useLoadout(m: LoadoutModel) {
  const { bell, call, cur, logActivity, pickChat, popRef, setPop } = m
  // Loadout: the prefs file shared with the app (client/prefs.ts).
  const [slots, setSlots] = useState(() => readLoadout(PREFS, (e) => queueMicrotask(() => logActivity(e)))) // not mid-render
  const [statusFields, setStatusFields] = useState(() => readStatusLine()) // the chat's status line (/statusline)
  const artsOn = () => readLabs().includes('artifacts')
  const [artsLab, setArtsLab] = useState(artsOn) // the Labs' artifacts: read on each prefs change, not each render
  // Factory's lab turned off elsewhere (the app, another TUI): its popup, and any it opened, close.
  const inFactory = (p?: Pop | null): boolean =>
    !!p && ((p.k === 'menu' && (p.kind === 'factory' || p.kind === 'facSettings')) || inFactory(p.up))
  useEffect(
    () =>
      watchLoadout(() => {
        setSlots(readLoadout(PREFS, logActivity))
        bell.current = readNotify()
        setStatusFields(readStatusLine())
        setArtsLab(artsOn())
        if (!readLabs().includes('factory') && inFactory(popRef.current)) setPop(null)
      }),
    [],
  )
  // What m edits: the new-chat form's loadout (back), else the selected chat's.
  function modelTarget(back?: FormPop): { host: string; project?: ProjectId; slot: Slot } | undefined {
    if (back) {
      const v = back.values
      const agent = v.agent as AgentKind
      return {
        host: v.host ?? '',
        project:
          back.handoff?.project
          ?? back.place?.project
          ?? back.kit?.projects.find((p) => p.label === v.project)?.id
          ?? wsChoices(v.host ?? '').find((c) => c.label === v.workspace)?.projectId,
        slot: { agent, model: v.model ?? '', ...(v.effort && { effort: v.effort }), ...(v.fast && { fast: true }) },
      }
    }
    if (!cur) return
    const s = cur.session
    return {
      host: cur.host.name,
      project: s.workspace.projectId,
      slot: {
        agent: s.agent,
        model: s.model ?? '',
        ...(s.effort && { effort: s.effort }),
        ...(s.fast && { fast: true }),
      },
    }
  }
  const slotLabel = (host: string, s: Slot, project?: ProjectId) =>
    modelLabel(s, modelsOf(call, host, s.agent, project))
  // A pick: into the form; for a chat, by session.configure: its own agent's; another agent's in a fork before its
  // first message, else in a new chat with the whole conversation (handOff), opened.
  function setModel(s: Slot, back: FormPop | undefined, keep: boolean) {
    if (back) {
      // another agent: its options start at the defaults
      const kept =
        s.agent === back.values.agent
          ? back.values
          : Object.fromEntries(Object.entries(back.values).filter(([k]) => !k.startsWith('opt:')))
      const f = {
        ...back,
        values: { ...kept, agent: s.agent, model: s.model, effort: s.effort ?? '', fast: s.fast ? '1' : '' },
      }
      const m = popRef.current
      return setPop(keep && m?.k === 'menu' ? { ...m, back: f } : f)
    }
    const r = cur
    if (!r) return
    const p = switchBy(r.session, s),
      host = r.host.name
    if (p) return void run(call(host, 'session.configure', p))
    void run(handOff(call, host, r.session, s, state.events.get(r.key)).then((n) => n && pickChat(key(host, n.id))))
  }
  // The menu over the form stays open on the form with the option set.
  function setOptionInForm(back: FormPop, id: string, v: string) {
    const m = popRef.current
    const f = { ...back, values: { ...back.values, [`opt:${id}`]: v } }
    setPop(m?.k === 'menu' ? { ...m, back: f } : f)
  }

  return { slots, statusFields, setStatusFields, artsLab, modelTarget, slotLabel, setModel, setOptionInForm }
}
export type Loadout = ReturnType<typeof useLoadout>
