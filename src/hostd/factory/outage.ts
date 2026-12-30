// The providers out: an outage puts its chat's provider out, its items wait with it, a probe or the human brings it back.
import { builtIn } from '../../agents.ts'
import { Duration } from '../../lib/time.ts'
import {
  midTurn,
  type Account,
  type AgentId,
  type AgentKind,
  type ProjectId,
  type Session,
  type SessionId,
  placeOf,
  standsFast,
} from '../../protocol.ts'
import { resolveAccount } from '../agents/accounts.ts'
import type { Ctx, Deps } from './factory.ts'
import {
  buildersIn,
  inRound,
  covers,
  maybeOut,
  outEntry,
  probeAt,
  probed,
  stillProbed,
  type FactoryConfig,
} from './policy/policy.ts'
import { said, type ItemRow, type Out } from './store/store.ts'

export function createOutage(cx: Deps, mods: () => Ctx) {
  const { current, db, get, logHere, patch, settings, store, probe, verdictOf, sessions } = cx
  // The host's out providers (kept in factory-store): a restart keeps them. A chat's account (id: a live
  // one's own), else a new chat's in project, as resolveAccount has it (claude cached); unknown past 10 s. known: the
  // last one per agent and project, for tick's start, which cannot wait.
  const known = new Map<string, Account>()
  const accountOf = async (agent: AgentId, project: ProjectId, id?: SessionId): Promise<Account> => {
    const unknown: Account = { id: 'unknown', agent, kind: 'other' }
    const chatAccount = () => {
      const { env, binary } = settings.spawn(agent, project, {})
      return resolveAccount(agent, { ...process.env, ...env }, { binary })
    }
    const lookup = (async () => (id && (await sessions.account(id))) || (await chatAccount()))().catch(
      () => unknown, // a missing secret: the chat would not start either
    )
    const a = await Promise.race([lookup, new Promise<Account>((f) => setTimeout(() => f(unknown), 10_000).unref())])
    if (a.id !== 'unknown') known.set(`${agent}\n${project}`, a) // a slow or failed lookup is asked again
    return a
  }
  // The out provider a chat (or a new one in project) of agent runs on. Throws once hostd stops: no caller goes on.
  const outFor = async (agent: AgentId, project: ProjectId, id?: SessionId) => {
    if (!store.providersOut().some((x) => x.agent === agent)) return null
    const a = await accountOf(agent, project, id)
    if (cx.down) throw new Error('hostd stopping')
    return store.providersOut().find((x) => covers(x, agent, a.id)) ?? null
  }
  // The agents of the line's builder lists (code and routine) that are out for a new chat.
  // agents: those to ask (the builder rows' unless given).
  const outsOf = async (c: FactoryConfig, project: ProjectId, agents: readonly AgentKind[] = buildersIn(c)) => {
    const out = new Set<AgentKind>()
    for (const a of new Set(agents)) if (await outFor(a, project)) out.add(a)
    return out
  }
  // As outFor for a new chat, at once: out, or maybe (its account not known yet: looked up for the next tick).
  const looking = new Set<string>()
  const outNow = (agent: AgentKind, project: ProjectId) => {
    const k = `${agent}\n${project}`,
      a = known.get(k)
    if (!a && !looking.has(k)) {
      looking.add(k)
      void accountOf(agent, project).finally(() => looking.delete(k))
    }
    return maybeOut(store.providersOut(), agent, a?.id)
  }
  // The chat an item runs on now: the one that works on it (workChat), till its verdict.
  const runsOn = (r: ItemRow) => (inRound(r) && verdictOf(r, r.round, r.seat) ? null : mods().workChat(r))
  // Items whose chat runs on the provider (runsOn).
  // A chat with no live account yet is looked up once per agent and project.
  const riding = async (e: Out) => {
    const memo = new Map<string, Promise<Account>>()
    const acc = (s: Session, project: ProjectId) => {
      const k = `${s.agent}\n${project}\n${sessions.account(s.id) ? s.id : ''}`
      if (!memo.has(k)) memo.set(k, accountOf(s.agent, project, s.id))
      return memo.get(k)!
    }
    const hit = await Promise.all(
      store.running().map(async (r) => {
        const s = runsOn(r)
        return s && covers(e, s.agent, (await acc(s, r.project)).id) ? { r, s } : null
      }),
    )
    return hit.filter((x) => x !== null)
  }
  // Its items wait till until: those waiting already and those mid-turn (a turn that fails waits by itself, one that
  // ends well goes on); an idle one waits only once it would send (gated).
  const hold = async (e: Out) => {
    for (const { r, s } of await riding(e)) {
      // As it is now: riding's lookups took a while (its turn may have ended, the item moved on).
      const now = !cx.down && get(r.project, r.key),
        c = now && placeOf(now) === placeOf(r) && runsOn(now)
      if (!now || !c || c.id !== s.id || !(now.wait_until || midTurn(c.status))) continue
      if (!now.wait_until) logHere(now, `provider ${e.key} out`)
      patch(now, { wait_until: e.until })
    }
  }
  // An outage puts its chat's provider out (outEntry), and its items wait with it.
  const markOut = async (id: SessionId, project: ProjectId, err: string, resetAt?: number | null) => {
    const s = db.get(id)!,
      a = await accountOf(s.agent, project, id),
      key = `${s.agent}:${a.id}`,
      who = a.email ?? a.label
    if (cx.down) return
    const now = Date.now(),
      reset = resetAt && resetAt > now ? resetAt : null
    const fresh = outEntry(
      { key, agent: builtIn(s.agent), account: a.id, ...(who && { label: who }), project, reset_at: reset, err },
      store.providerWas(key),
      now,
    )
    if (fresh) store.putOut(reset ? { ...fresh, until: probeAt(reset, now) } : fresh)
    const e = store.providerOut(key)
    if (e) await hold(e)
  }
  // Back (a probe, the human): at once; its waiting items carry on (resume, step), unless it is out again meanwhile.
  const clearOut = async (key: string, by: string | null = null) => {
    const e = store.providerOut(key)
    if (!e) return
    store.providerBack(key, Date.now())
    store.putEvent(e.project, 'back', key, by)
    for (const { r } of await riding(e)) {
      const now = !cx.down && !store.providerOut(key) && get(r.project, r.key)
      if (now && now.wait_until) patch(now, { wait_until: 1 })
    }
    setTimeout(() => mods().tick())
  }
  // One probe at a time per provider whose until is over (no model call): its reading judged (probed), applied only to
  // the entry it probed (stillProbed).
  const probing = new Set<string>()
  const probeOuts = () => {
    for (const p of store.providersOut())
      if (p.until <= Date.now() && !probing.has(p.key)) {
        probing.add(p.key)
        void probe(p.agent, p.project)
          .catch((e: unknown) => ({ windows: [], error: String((e as Error)?.message ?? e) }))
          .then((u) => {
            const now = cx.down ? null : store.providerOut(p.key)
            if (!now || !stillProbed(now, p.until)) return
            const next = probed(now, u, Date.now())
            if (!next) return clearOut(p.key)
            store.putOut({ ...now, ...next })
            if (store.providerEvent(p.key) !== 'probe') store.putEvent(now.project, 'probe', p.key) // the outage's first
            return hold({ ...now, ...next })
          })
          .catch(() => {})
          .finally(() => probing.delete(p.key))
      }
  }
  // A send to the builder waits while its provider is out: resume takes it up again once back.
  const gated = async (r: ItemRow, s: Session) => {
    const o = await outFor(s.agent, r.project, s.id)
    if (o) patch(r, { wait_until: o.until })
    return !!o
  }
  // An item's settled chat stopped by its usage limit goes on once its provider is back, whatever the chat's limit mode:
  // its own resume sends a message that the limit refused again. One that resumes, or may have resumed, is left alone.
  const pastLimit = async (was: ItemRow, s: Session) => {
    const limit = sessions.limitOf(s.id)
    if (!limit || limit.resuming || limit.uncertain || !was.wait_until || was.wait_until > Date.now()) return
    const o = await outFor(s.agent, was.project, s.id),
      r = current(was)
    if (!r) return
    patch(r, { wait_until: Math.max(o?.until ?? 0, Date.now() + Duration.Minute) }) // not again each tick
    if (o) return
    // refused: the chat keeps its limit, tried again later unless it is uncertain now
    await sessions.resumeLimit({ session: s.id, seq: limit.seq }).catch(() => {})
    const now = current(r)
    if (now && !sessions.limitOf(s.id)) patch(now, { wait_until: null, ...(!standsFast(placeOf(now)) && said(null)) })
  }
  return { accountOf, outsOf, outFor, outNow, markOut, clearOut, probeOuts, gated, pastLimit }
}
