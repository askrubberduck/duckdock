// The human's hands on an item: a parked one's acts (accept, requeue, drop), stop, rank; the halt, a provider's resume;
// one more try of a parked item, for the ladder; the PRs on their way.
import {
  because,
  isFault,
  isReviewFail,
  needOf,
  standsFast,
  whyText,
  midTurn,
  rerank,
  takesWip,
  HostError,
  type Params,
  type ProjectId,
  placeOf,
  FOREMAN_BY,
  HUMAN_BY,
} from '../../protocol.ts'
import { still, type Effects } from './acts.ts'
import type { Ctx, Deps } from './factory.ts'
import { createPrompt } from './prompt.ts'
import { isDoc } from './store/rows.ts'
import {
  alreadyOf,
  chainOf,
  dueAdd,
  whyOf,
  type By,
  type ChainStep,
  type ItemPatch,
  type ItemRow,
} from './store/store.ts'

const BY = { by: HUMAN_BY },
  HUMAN = because('by', BY)

export type BotRetry = { project: ProjectId; key: string; name: string; once: (run: number) => boolean }
export function createHuman(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    config,
    db,
    flip,
    halted,
    leads,
    logHere,
    transition,
    must,
    hold,
    raw,
    sessions,
    patch,
    settings,
    store,
    verdictOf,
  } = cx
  const { reworkText } = createPrompt(cx, mods)
  // The PRs under way, by project/key: a repeat click gets the same call (push and gh pr create once).
  const toPr = new Map<string, Promise<void>>()
  // The chain with a mark of the human's requeue: the rounds before it count no more (askedAt). A mark
  // names no builder: whoever builds then (otherBuilder).
  const chainMark = (r: ItemRow) => JSON.stringify([...chainOf(r), { round: r.round } satisfies ChainStep])
  // The item's builder chat, unless it failed for good: one more try goes to it.
  const live = (r: ItemRow) => ((s) => (s?.status === 'error' ? null : s))(chat(r))
  // After an act's await: still parked, no To PR under way, and no turn of its chat that would go on while the line
  // moves it (an approval waits, say).
  const parked = (r: ItemRow) => {
    if (toPr.has(`${r.project}/${r.key}`)) throw new HostError('stale', `${r.key} is going to PR`)
    const now = still(cx, r),
      s = chat(now)
    if (s && midTurn(s.status)) throw new Error(`${r.key}'s builder chat is mid-turn: answer the chat's approval first`)
    return now
  }
  // The item on its way to its PR from its park: its PUSH wait shows, a repeat click gets the same call.
  const going = (r: ItemRow, f: () => Promise<void>) => {
    const k = `${r.project}/${r.key}`,
      s = bindings.of(r, 'builder')?.session
    const v = f().finally(() => (toPr.delete(k), s && sessions.touch(s)))
    toPr.set(k, v)
    if (s) sessions.touch(s) // its chat owes nothing while busy (Session.owes), and again after
    return v
  }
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
        (e) => void (!cx.down && logHere(at, `tracker: ${(e as Error)?.message ?? e}`)),
      )
  }
  // A parked item's work judged again as it stands, on its HEAD, so a claim's checks (openRound) hold for it; a new
  // round, its builder chat not told. may: asked right before the move; false, nothing is done.
  async function judgeAgainBy(r: ItemRow, by: string, may: () => boolean) {
    if (!config(r.project)) throw new Error(`${r.key}'s project has no factory settings`)
    if (isDoc(r) && !r.doc) throw new Error(`${r.key} has no document handed in: queue it again`)
    const w = r.workspace ? db.workspace(r.workspace) : null
    if (!w || !(await sessions.workspaceRevive(w.id))) throw new Error(`${r.key}'s workspace is gone: queue it again`)
    const st = await sessions.workspaceStatus({ id: w.id })
    if (!isDoc(r) && !st.ahead)
      throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
    const diff = await mods().diffAt(r, st, st.head?.sha)
    if (!diff) throw new Error(`${r.key}'s changed paths cannot be listed`)
    const now = parked(r)
    if (!may()) return
    patch(now, diff)
    const fresh = { criteria: null, check_out: null, turns: 0, cost_usd: 0, wait_until: null, stall: 0 }
    // judged as its builder's claim is
    if (
      transition(
        now,
        leads(now, 'pass', 'build'),
        because('by', { by }),
        { ...fresh, sha: st.head?.sha ?? null },
        { by },
      )
    )
      mods().again(now)
  }
  // One more attempt on a parked item: the same chat gets what failed (a failed review's park) or what stopped it and the
  // note, no queue, attempts as they are. by: the ladder, or a helper. may: as judgeAgainBy's.
  async function reworkBy(r: ItemRow, note: string | undefined, by: string, may: () => boolean): Promise<void> {
    const why = whyOf(r.why),
      v = isReviewFail(why) ? verdictOf(r) : undefined,
      failed = v && !v.pass ? v : undefined
    if (!why) throw new Error(`${r.key} is not parked: queue it again`)
    if (!live(r)) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
    if (r.workspace && !(await sessions.workspaceRevive(r.workspace)))
      throw new Error(`${r.key}'s workspace is gone: queue it again`)
    // the await let a To PR, a move or the chat's removal in: judged again on the row as it is now
    const now = parked(r),
      s = live(now)
    if (!s) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
    // it takes no message: refused before the move
    if (s.status === 'released') throw new Error(`${r.key}'s builder chat is open in its own CLI: take it back first`)
    if (!may()) return
    const left = failed?.criteria.filter((x) => !x.pass) ?? []
    const text =
      failed && left.length
        ? reworkText(now, left, failed.notes)
        : `duckdock factory: the factory sends this task back to you. It stopped on: ${whyText(why)}.${why.code === 'checkFailed' ? ` Run the project's check to see its output: ${config(now.project)?.check?.join(', ')}.` : ''}${note ? `\n\n${note}` : ''}\n\n${isDoc(now) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`
    const { due: was, doc } = now,
      f: ItemPatch = {
        stall: 0,
        turns: 0,
        cost_usd: 0,
        due: dueAdd(now, { note: 'rework', text }),
        ...store.refusedDoc(now),
      }
    if (!transition(now, 'build', because('by', { by }), f, { by })) return
    // the chat refused it: parked again as it was
    await mods()
      .judgeNow(now)
      .catch((e) => {
        if (placeOf(must(r.project, r.key)) === 'build') (hold(now, why), patch(now, { due: was, doc }))
        throw e
      })
  }
  function requeueBy(r: ItemRow, by: string) {
    const mine = by === FOREMAN_BY // the ladder's: its tries count on
    const f = {
      ...(!mine && { attempts: 0, chain: chainMark(r) }),
      turns: 0,
      cost_usd: 0,
      stall: 0,
      wait_until: null,
      waits: 0,
      asks: 0,
      ...store.refusedDoc(r),
    }
    // what its builder never heard goes on with it, to the next one if its chat is gone
    const moved = transition(r, 'queued', because('by', { by }), { ...f, due: r.due }, { by })
    if (moved && !chat(r)) bindings.unbind(r)
    setTimeout(mods().tick)
  }
  // The item parked, then f's move of it, then the turns of its chats ended: their ends find no working item to judge.
  function halting(r: ItemRow, f: () => unknown): void | Promise<void> {
    const chats = takesWip(placeOf(r)) ? mods().midChats(r) : []
    raw.transaction(() => {
      if (takesWip(placeOf(r))) transition(r, 'hold', because('stopped', {}), { wait_until: null }, BY)
      f()
    })()
    if (chats.length)
      return Promise.all(chats.map((s) => sessions.interrupt({ session: s.id }))).then(() => {})
  }
  return {
    api: {
      // A bot's one more attempt on a parked item (helper.agent_retry), only after a stop that says nothing of the work
      // and that the human alone can take up. Its builder chat goes on, or a new builder starts when that chat is gone.
      // once: false, a bot sent this run back already; asked right before the move, so that a refusal spends nothing.
      async retryBot(p: BotRetry) {
        const r = cx.get(p.project, p.key.toUpperCase()),
          why = r && placeOf(r) === 'hold' ? whyOf(r.why) : null
        if (!r || !why) throw new HostError('refused', `${p.key} is not a stopped task of this project`)
        const chance = isFault(why) || why.code === 'chat' || why.code === 'late'
        if (!chance || r.writes || needOf(mods().view(r))?.kind !== 'hold')
          throw new HostError('refused', `${r.key} stopped on what the human decides: ${whyText(why)}`)
        const now = parked(r)
        let first = true
        const once = () => (first = p.once(now.run))
        if (live(now)) await reworkBy(now, undefined, p.name, once)
        else if (once()) requeueBy(now, p.name)
        if (!first)
          throw new HostError('refused', `a helper sent ${now.key} back to work already: the human decides now`)
        return { key: now.key, at: placeOf(must(now.project, now.key)) }
      },
      // The items going to PR now (the push wait), held in memory: server/server.ts factorySeen's gate.
      goingToPr: () => [...toPr.keys()].join(' '),
      halt(p: Params<'factory.halt'>) {
        db.mustProject(p.project)
        if (p.on !== halted(p.project)) store.putEvent(p.project, p.on ? 'halt' : 'resume', null, HUMAN_BY)
        flip(p.project, { halted: p.on ? { at: Date.now(), by: HUMAN_BY } : undefined })
        if (!p.on) setTimeout(mods().tick)
        return {}
      },
      async providerResume(p: Params<'factory.providerResume'>) {
        if (!store.providerOut(p.key)) throw new Error(`no provider ${p.key.slice(0, 100)} out`)
        await mods().clearOut(p.key, HUMAN_BY)
        return {}
      },
    },
    acts: {
      requeue(r) {
        if (standsFast(placeOf(r))) return mods().stepAgain(r)
        const go = () => requeueBy(must(r.project, r.key), BY.by)
        if (!takesWip(placeOf(r))) return go()
        return Promise.resolve(halting(r, () => {})).then(go)
      },
      drop: (r) => halting(r, () => transition(must(r.project, r.key), 'dropped', HUMAN, {}, BY)),
      // The work as it stands, over what stopped it: on past a project's step; a claim of done already ends as a
      // reviewer's pass would; else the branch's PR, whatever its review says.
      accept(r) {
        if (standsFast(placeOf(r))) return mods().stepPast(r)
        if (whyOf(r.why)?.code === 'already' && alreadyOf(r)) return doneAlready(r, BY)
        return going(r, async () => {
          if (isDoc(r))
            throw new Error(`${r.key} is a ${r.kind} item: its document waits for your accept, not for a PR`)
          if (halted(r.project)) throw new Error(`the line of ${r.project} is halted: no PR is made`)
          const w = r.workspace ? db.workspace(r.workspace) : null
          if (!w?.branch) throw new Error(`${r.key} has no workspace branch`)
          if (!(await sessions.workspaceRevive(w.id)))
            throw new Error(`${r.key}'s workspace and its branch ${w.branch} are gone: queue it again`)
          const st = await sessions.workspaceStatus({ id: r.workspace! })
          if (!st.ahead) throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
          if (st.dirty) throw new Error(`${r.key} has ${st.dirty} uncommitted change(s)`)
          still(cx, r)
          // The human's accept on the sha that the card showed ([factory.merge] M1, M5, M6); a later commit opens unsigned.
          const head = st.head?.sha ?? null,
            diff = await mods().diffAt(r, st, head)
          still(cx, r)
          const same = head === r.sha
          patch(r, { ...diff, sha: head, signed: same ? head : null, ...(!same && { check_out: null }) })
          logHere(r, 'to PR by the human', BY)
          const verdict = verdictOf(r)
          await mods().pr(r, verdict?.sha === r.sha ? verdict : undefined) // the reviewer's table goes on the PR when it judged this HEAD
        })
      },
      stop: (r) => halting(r, () => {}),
      // The human's order of a queued item in its project's queue (protocol.ts rerank).
      rank(r, { before }) {
        const queue = store.queueOf(r.project),
          ranks = rerank(queue, r.key, before?.toUpperCase() ?? null)
        if (!ranks) throw new Error(`${before} is not queued in this project`)
        raw.transaction(() => ranks.forEach((x) => store.setRank(r.project, x.key, x.rank)))()
      },
    } satisfies Partial<Effects>,
    doneAlready,
    chainMark,
    halting,
    liveBuilder: live,
    going,
    reworkBy,
    requeueBy,
    judgeAgainBy,
    parked,
    prGoing: (r: Pick<ItemRow, 'project' | 'key'>) => toPr.get(`${r.project}/${r.key}`),
  }
}
