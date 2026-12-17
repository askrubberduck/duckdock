import {
  because,
  whyText,
  midTurn,
  RUNNING,
  queueOf,
  rerank,
  rankable,
  resolveRefusal,
  type FactoryItem,
  type Params,
} from '../protocol.ts'
import { isDoc } from './factory-policy.ts'
import { createPrompt } from './factory-prompt.ts'
import { alreadyOf, chainOf, whyOf, type By, type ChainStep, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The human's hands on an item: resolve (to PR, done already, review again, rework, queue or drop), stop, rank, the
// halt, a provider's resume; the To PR calls under way.
export function createHuman(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    config,
    db,
    flip,
    halted,
    log,
    transition,
    must,
    hold,
    raw,
    send,
    sessions,
    patch,
    settings,
    store,
    verdictOf,
  } = cx
  const { reworkText } = createPrompt(cx, mods)
  // The user's To PR under way, by project/key: a repeat click gets the same call (push and gh pr create once).
  const toPr = new Map<string, Promise<FactoryItem>>()
  // The chain with a new divergence window from the human's resolve or queue: the rounds before it count no more
  // (divergeOf). A mark names no builder: whoever builds then (diverge).
  const chainMark = (r: ItemRow) => JSON.stringify([...chainOf(r), { round: r.round } satisfies ChainStep])
  // The item's builder chat, unless it failed for good: the human's rework goes to it.
  const live = (r: ItemRow) => ((s) => (s?.status === 'error' ? null : s))(chat(r))
  // A pass on done already: the item ends without a PR, its ticket done, told what did it.
  function doneAlready(r: ItemRow, w?: By) {
    const { ref } = alreadyOf(r)!
    if (!transition(r, 'already', because('already', { ref }), {}, w)) return
    const c = config(r.project)
    if (!c || c.tracker === false) return
    const at = { ...r }
    void cx
      .tell(
        r.project,
        r.key,
        settings.redactStored(
          `duckdock factory: ${r.key} was done already, by ${ref}. A review found every criterion met.`,
        ),
      )
      .then(
        () => !cx.down && mods().ticket(at, 'done'),
        (e) => void (!cx.down && log(at, at.state, at.state, `tracker: ${(e as Error)?.message ?? e}`)),
      )
  }
  return {
    api: {
      // The items going to PR now (FactoryItem.busy 'pr'), held in memory: server.ts factorySeen's gate.
      goingToPr: () => [...toPr.keys()].join(' '),
      // The human's order of a queued item in its project's queue (protocol.ts rerank).
      rank(p: Params<'factory.rank'>): FactoryItem {
        const r = must(p.project, p.key.toUpperCase())
        if (!rankable(r))
          throw new Error(`${r.key} is ${r.blocked ? 'blocked' : r.state}: only a queued item is ordered`)
        const queue = queueOf(store.queuedRanks(r.project), (x) => x.created_at),
          ranks = rerank(queue, r.key, p.before?.toUpperCase() ?? null)
        if (!ranks) throw new Error(`${p.before} is not queued in this project`)
        raw.transaction(() => ranks.forEach((x) => store.setRank(r.project, x.key, x.rank)))()
        return mods().view(must(r.project, r.key))
      },
      halt(p: Params<'factory.halt'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        if (p.on !== halted(p.project)) store.putEvent(p.project, p.on ? 'halt' : 'resume', null, 'the human')
        flip(p.project, { halted: p.on ? { at: Date.now(), by: 'the human' } : undefined })
        if (!p.on) setTimeout(mods().tick)
        return {}
      },
      async resolve(p: Params<'factory.resolve'>): Promise<FactoryItem> {
        const r = must(p.project, p.key.toUpperCase())
        if (r.race) throw new Error(`${r.key} races ${r.race}: it is never resolved`)
        const k = `${r.project}/${r.key}`,
          going = toPr.get(k)
        if (going) {
          if (p.to === 'pr') return going
          throw new Error(`${r.key} is going to PR`)
        }
        const refusal = resolveRefusal(r.key, r.state, p.to)
        if (refusal) throw new Error(refusal)
        if (p.to === 'pr') {
          // The artifacts as the claim's are judged (commits ahead, a clean tree); the verdict is the human's to override.
          const s = bindings.of(r, 'builder')?.session
          const v = (async () => {
            if (isDoc(r))
              throw new Error(`${r.key} is a ${r.kind} item: its document goes to its acceptor, not to a PR`)
            if (halted(r.project)) throw new Error(`the line of ${r.project} is halted: no PR is made`)
            const w = r.workspace ? db.workspace(r.workspace) : null
            if (!w?.branch) throw new Error(`${r.key} has no workspace branch`)
            if (!(await sessions.workspaceRevive(w.id)))
              throw new Error(`${r.key}'s workspace and its branch ${w.branch} are gone: queue it again`)
            const st = await sessions.workspaceStatus({ id: r.workspace! })
            if (!st.ahead) throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
            if (st.dirty) throw new Error(`${r.key} has ${st.dirty} uncommitted change(s)`)
            if (must(r.project, r.key).state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
            patch(r, { sha: st.head?.sha ?? null, signed: st.head?.sha ?? null }) // the human's accept on this sha ([factory.merge] M5, M6)
            log(r, r.state, r.state, 'to PR by the human', { by: 'the human' })
            const verdict = verdictOf(r)
            await mods().pr(r, verdict?.sha === r.sha ? verdict : undefined) // the reviewer's table goes on the PR when it judged this HEAD
            toPr.delete(k) // done: the answer is not busy
            return mods().view(must(r.project, r.key))
          })().finally(() => (toPr.delete(k), s && sessions.touch(s)))
          toPr.set(k, v)
          if (s) sessions.touch(s) // its chat owes nothing while busy (Session.owes), and again after
          return v
        }
        if (p.to === 'already') {
          // the human's accept of a claim no reviewer judged (no seats): ends as a reviewer's pass would
          if (!alreadyOf(r)) throw new Error(`${r.key} claims nothing done already`)
          doneAlready(r, { by: 'the human' })
          return mods().view(must(r.project, r.key))
        }
        // a chat mid-turn (an approval waits, say) would go on while the line moves the item
        const busy = (x: ItemRow) => ((s) => !!s && midTurn(s.status))(chat(x))
        if (p.to === 'reviewing') {
          // the human's review again of a parked item's work as it stands: claimed again on its HEAD, so the claim's
          // checks (step) hold for it; a new round, its builder chat not told
          if (p.note) throw new Error(`${r.key}: a review again takes no note`)
          if (!config(r.project)) throw new Error(`${r.key}'s project has no factory settings`)
          if (isDoc(r) && !r.doc) throw new Error(`${r.key} has no document handed in: queue it again`)
          const w = r.workspace ? db.workspace(r.workspace) : null
          if (!w || !(await sessions.workspaceRevive(w.id)))
            throw new Error(`${r.key}'s workspace is gone: queue it again`)
          const st = await sessions.workspaceStatus({ id: w.id })
          if (!isDoc(r) && !st.ahead)
            throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
          if (toPr.has(k)) throw new Error(`${r.key} is going to PR`)
          const now = must(r.project, r.key)
          if (now.state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
          if (busy(now)) throw new Error(`${r.key}'s builder chat is mid-turn: answer the chat's approval first`)
          transition(
            now,
            'claimed',
            because('by', { by: 'the human' }),
            { sha: st.head?.sha ?? null, turns: 0, cost_usd: 0, wait_until: null, stall: 0, chain: chainMark(now) },
            { by: 'the human' },
          )
          mods().again(now)
          return mods().view(must(r.project, r.key))
        }
        if (p.to === 'rework') {
          // the human's one more attempt on a parked item: the same chat gets what failed (a failed review's park) or
          // the human's note alone, no queue, attempts as they are
          const why = whyOf(r.why),
            v = why?.code === 'reviewFailed' ? verdictOf(r) : undefined,
            failed = v && !v.pass ? v : undefined
          if (!why) throw new Error(`${r.key} is not parked: queue it again`)
          if (!live(r)) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
          if (r.workspace && !(await sessions.workspaceRevive(r.workspace)))
            throw new Error(`${r.key}'s workspace is gone: queue it again`)
          // the await let a To PR, a move or the chat's removal in: judged again on the row as it is now
          if (toPr.has(k)) throw new Error(`${r.key} is going to PR`)
          const now = must(r.project, r.key),
            s = live(now)
          if (now.state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
          if (!s) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
          if (busy(now)) throw new Error(`${r.key}'s builder chat is mid-turn: answer the chat's approval first`)
          transition(
            now,
            'working',
            because('by', { by: 'the human' }),
            { stall: 0, turns: 0, cost_usd: 0 },
            { by: 'the human' },
          )
          const text = failed
            ? reworkText(
                now,
                failed.criteria.filter((x) => !x.pass),
                failed.notes,
                p.note,
              )
            : `duckdock factory: the human sends this task back to you. It stopped on: ${whyText(why)}.${why.code === 'checkFailed' ? ` Run the project's check to see its output: ${config(now.project)?.check?.join(', ')}.` : ''}${p.note?.trim() ? `\n\nThe human's note: ${p.note.trim()}` : ''}\n\n${isDoc(now) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`
          // not delivered: parked again as it was, so the human can rework again
          await send(now, s.id, text, 'rework').catch((e) => {
            if (must(r.project, r.key).state === 'working') hold(now, why)
            throw e
          })
          return mods().view(must(r.project, r.key))
        }
        const lost = p.to === 'queued' && !chat(r) // its chat gone: start makes a new one
        const moved = transition(
          r,
          p.to,
          because('by', { by: 'the human' }),
          p.to === 'queued'
            ? {
                attempts: 0,
                turns: 0,
                cost_usd: 0,
                stall: 0,
                wait_until: null,
                waits: 0,
                asks: 0,
                chain: chainMark(r),
              }
            : {},
          { by: 'the human' },
        )
        if (moved && lost) bindings.unbind(r, 'builder')
        if (p.to === 'queued') setTimeout(mods().tick)
        return mods().view(r)
      },
      async providerResume(p: Params<'factory.providerResume'>) {
        if (!store.providerOut(p.key)) throw new Error(`no provider ${p.key.slice(0, 100)} out`)
        await mods().clearOut(p.key, 'the human')
        return {}
      },
      // Parked first: the interrupted turns' ends find no working item to judge.
      async stopItem(p: Params<'factory.stop'>): Promise<FactoryItem> {
        const r = must(p.project, p.key.toUpperCase())
        if (!RUNNING.includes(r.state))
          throw new Error(`${r.key} is ${r.state}; only a planning, working, claimed or reviewing item is stopped`)
        if (r.race)
          return (
            mods().lose(r, because('raceOff', { text: 'stopped by the human' })), mods().view(must(r.project, r.key))
          )
        const chats = mods().midChats(r)
        transition(r, 'waiting-human', because('stopped', {}), { wait_until: null }, { by: 'the human' })
        for (const s of chats) await sessions.interrupt({ session: s.id })
        return mods().view(must(r.project, r.key))
      },
    },
    doneAlready,
    prGoing: (r: Pick<ItemRow, 'project' | 'key'>) => toPr.has(`${r.project}/${r.key}`),
  }
}
