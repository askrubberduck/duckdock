import { useState, useEffect } from 'react'

import { canSeed, seedLoadout, type Slot, modelLabel, switchBy } from '../../client/models.ts'
import { readLoadout, PREFS, watchLoadout, readBell, readLabs, writeLoadout } from '../../client/prefs.ts'
import { state, notify, key } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type AgentKind, type ProjectId } from '../../protocol.ts'
import { type Pop, type FormPop } from '../items/pop.ts'
import { listing, listings } from '../listing.ts'
import { connectedHosts, wsChoices, run } from '../nav.ts'
import { type Nav } from './use-nav.ts'
import { type Title } from './use-title.ts'

type LoadoutModel = Pick<Title, 'bell'>
  & Pick<Nav, 'cur' | 'pickChat' | 'popRef' | 'setPop'> & { call: Client['call']; logActivity: (line: string) => void }
// The loadout and the models menu's picks: a chat's model in place or a hand-off, or the new-chat form's.
export function useLoadout(m: LoadoutModel) {
  const { bell, call, cur, logActivity, pickChat, popRef, setPop } = m
  // Loadout: the prefs file shared with the app (client/prefs.ts); seeded once from the hosts' model settings.
  const [slots, setSlots] = useState(() => readLoadout(PREFS, (e) => queueMicrotask(() => logActivity(e)))) // not mid-render
  // Factory's lab turned off elsewhere (the app, another TUI): its popup, and any it opened, close.
  const inFactory = (p?: Pop | null): boolean =>
    !!p && ((p.k === 'menu' && (p.kind === 'factory' || p.kind === 'facSettings')) || inFactory(p.up))
  useEffect(
    () =>
      watchLoadout(() => {
        setSlots(readLoadout(PREFS, logActivity))
        bell.current = readBell()
        if (!readLabs().includes('factory') && inFactory(popRef.current)) setPop(null)
      }),
    [],
  )
  const online = connectedHosts().join()
  useEffect(() => {
    if (slots || !canSeed(state.hosts)) return
    let live = true
    void Promise.all(
      connectedHosts().map((h) =>
        call(h, 'settings.get', {}).then(
          (v) => ({ name: h, settings: v.host }),
          () => null,
        ),
      ),
    ).then((r) => {
      if (!live) return
      const l = seedLoadout(r.filter((x) => x !== null))
      const had = readLoadout(PREFS, () => {}) // the app may have seeded it meanwhile
      if (!had) writeLoadout(l)
      setSlots(had ?? l)
    })
    return () => void (live = false)
  }, [online, !slots])
  // What m edits: the new-chat form's loadout (back), else the selected chat's.
  function modelTarget(back?: FormPop): { host: string; project?: ProjectId; slot: Slot } | undefined {
    if (back) {
      const v = back.values
      const agent = v.agent as AgentKind
      return {
        host: v.host ?? '',
        project: back.place?.project ?? wsChoices(v.host ?? '').find((c) => c.label === v.workspace)?.projectId,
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
  const slotLabel = (host: string, s: Slot, project?: ProjectId) => modelLabel(s, listing(call, host, s.agent, project))
  // A pick: into the form; for a chat, its own agent's in place (session.configure), another agent's in a new
  // chat (session.handoff) after a y.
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
    const how = switchBy(r.session.agent, r.session.status, s)
    if (how === 'busy') return notify(`✕ ${t('handoff.busy')}`)
    if (how === 'configure')
      return void run(
        call(r.host.name, 'session.configure', {
          session: r.session.id,
          model: s.model || null,
          effort: s.effort || null,
          fast: s.fast || null,
        }),
      )
    const host = r.host.name
    // a slot's fast is dropped where the listing says the model has none (hostd would refuse it), as in the app
    // (kept while the listing is still loading)
    const known = listings.get(`${host}/${s.agent}/${r.session.workspace.projectId}`)?.models
    const fast = s.fast && (known ? !!known.find((x) => x.id === s.model)?.fast : true)
    setPop({
      k: 'choose',
      at: Date.now(),
      text: `${t('handoff.title', { target: `${s.agent} · ${slotLabel(host, s, r.session.workspace.projectId)}` })}? ${t('handoff.note')}`,
      opts: {
        y: () =>
          call(host, 'session.handoff', {
            session: r.session.id,
            agent: s.agent,
            ...(s.model && { model: s.model }),
            ...(s.effort && { effort: s.effort }),
            ...(fast && { fast: true }),
          }).then((n) => pickChat(key(host, n.id))),
      },
    })
  }
  // The menu over the form stays open on the form with the option set.
  function setOptionInForm(back: FormPop, id: string, v: string) {
    const m = popRef.current
    const f = { ...back, values: { ...back.values, [`opt:${id}`]: v } }
    setPop(m?.k === 'menu' ? { ...m, back: f } : f)
  }

  return { slots, modelTarget, slotLabel, setModel, setOptionInForm }
}
export type Loadout = ReturnType<typeof useLoadout>
