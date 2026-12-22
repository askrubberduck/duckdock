import { existsSync, rmSync } from 'node:fs'

import { flights } from '../cache.ts'
import {
  FACTORY_DEFAULTS as DEFAULTS,
  reviewerOf,
  rulingOf,
  titleOf,
  type FactoryDecision,
  type FactoryItem,
  type ItemChat,
  type ProjectId,
  type ViewState,
  placeOf,
  atGate,
  type Place,
  isJudging,
  isOwn,
  stepChatOf,
  stepsOf,
} from '../protocol.ts'
import { suspectOf } from './factory-policy-release.ts'
import { lineFacts, limitsOf } from './factory-policy-rules.ts'
import { amendsOf, ownAsked } from './factory-policy-verdict.ts'
import { inRound, askShown, isDoc } from './factory-policy.ts'
import { authorOf } from './factory-steps.ts'
import {
  adviceOf,
  askingOf,
  askOf,
  toItem,
  viewStates,
  whyOf,
  type Dispute,
  type ItemRow,
  type ShownChat,
} from './factory-store.ts'
import { asksOf, waitsOf, type WaitFacts } from './factory-waits.ts'
import type { Ctx, Deps } from './factory.ts'
import { gitLimits, tryGit, worktreeDetach } from './git.ts'

// An item as shown (factory.view, list), and its views' builds and serves (views.ts).
export function createViews(cx: Deps, mods: () => Ctx) {
  const {
    config,
    db,
    effectiveOr,
    get,
    gitEnv,
    must,
    resultOf,
    sessions,
    settings,
    store,
    switches,
    verdictOf,
    views,
  } = cx
  // Views (views.ts): a view's build or serve never moves its item; only its views column says how it went.
  const inGate = (p: Place | null) => !!p && atGate(p)
  const viewsOf = (project: ProjectId) => effectiveOr(project, (s) => s.views ?? {}, {})
  // In flight: a gate worktree being made, by project/key/run (one an item's run, however many views ask); origin's fetch, by
  // checkout (one for builds starting together); the gate's builds, a chain a project (one at a time).
  const dirs = flights<string | null>(),
    fetches = flights<unknown>(),
    gateRuns = new Map<string, Promise<unknown>>()
  // At the gate its own worktree of origin's head (detached; the project's checkout is never touched), else its workspace's.
  function viewDir(r: ItemRow): Promise<string | null> {
    if (!atGate(placeOf(r))) return Promise.resolve(r.workspace ? (db.workspace(r.workspace)?.dir ?? null) : null)
    return dirs.run(`${r.project}/${r.key}/${r.run}`, () => gateDir(r))
  }
  async function gateDir(r: ItemRow): Promise<string | null> {
    const was = get(r.project, r.key)?.view_dir
    if (was && existsSync(was)) return was
    const main = db.project(r.project)?.path,
      env = gitEnv()
    if (!main) return null
    await fetches.run(main, () => tryGit(main, ['fetch', '-q', settings.remote(r.project)], env, gitLimits.callMs))
    const wt = views.gateDir(main)
    const o = settings.remote(r.project)
    for (const ref of [`${o}/${await mods().headOf(main, o, new Map(), env)}`, 'HEAD']) {
      if (!(await worktreeDetach(main, wt, ref, env))) continue
      const now = get(r.project, r.key)
      if (!now || now.run !== r.run || !atGate(placeOf(now))) return (await dropDir(r.project, wt), null) // it left the gate meanwhile
      store.setViewDir(r.project, r.key, wt)
      return (r.view_dir = wt)
    }
    rmSync(wt, { recursive: true, force: true })
    return null
  }
  const dropDir = async (project: ProjectId, dir: string) => {
    views.stop(dir) // its builds' chats and its serves first
    const main = db.project(project)?.path
    if (main) await tryGit(main, ['worktree', 'remove', '--force', dir], gitEnv(), gitLimits.callMs)
  }
  // One view's build for the item's run, its state stored as it goes (no updated_at: the item did not move). At the
  // gate, after the project's builds before it (a build under way in the same tree joined instead).
  function viewRun(r: ItemRow, name: string): Promise<ViewState> {
    const stage = atGate(placeOf(r)) ? 'gate' : 'accept',
      run = r.run
    // s stored as the view's entry (null: the entry dropped), and returned. Its end told once, by the call that said
    // building (queued, or its build started): one that joined a build under way leaves it to that build's starter.
    let started = false
    const put = <S extends ViewState | null>(s: S): S => {
      const now = get(r.project, r.key)
      if (!now || now.run !== run) return s
      const vs = viewStates(now.views).filter((x) => x.name !== name)
      store.setViews(r.project, r.key, s ? [...vs, s] : vs)
      if (s?.state === 'building') started = true
      if (started && s && s.state !== 'building')
        views.ended({ at: { project: r.project, key: r.key }, v: s, ws: now.workspace ?? null })
      return s
    }
    // its own failure before any build: its end to tell
    const failed = (log: string): ViewState => ((started = true), put({ name, state: 'failed', stage, log }))
    // Its item left the gate while it waited: its building entry dropped, nothing of it is shown.
    const left: ViewState = { name, state: 'failed', stage, log: 'it left the gate before its build' }
    return (async () => {
      const dir = await viewDir(r),
        main = db.project(r.project)?.path
      if (!dir || !main) return failed('no directory for the view')
      const go = () =>
        views.run(
          r.project,
          main,
          dir,
          name,
          {
            ticket: titleOf(r.prompt),
            range: stage === 'accept' && r.base && r.sha ? `${r.base}..${r.sha}` : '',
            stage,
          },
          () => put({ name, state: 'building', stage }),
        )
      if (stage !== 'gate' || views.state(dir, name)?.state === 'building') return put(await go())
      put({ name, state: 'building', stage })
      const p = (gateRuns.get(r.project) ?? Promise.resolve()).then(async () => {
        const now = get(r.project, r.key)
        if (!(now && now.run === run && atGate(placeOf(now)) && existsSync(dir))) return (put(null), left)
        return put(await go())
      })
      gateRuns.set(
        r.project,
        p.catch(() => {}),
      )
      return await p
    })().catch((e) => failed(String((e as Error)?.message ?? e))) // the view gone from the settings, a trusted file broken: never left building
  }
  // The views whose at names the stage, each run by itself. At the gate only for what the owner put on the line (the
  // human's enqueue, a user's chat): the agent builds with bypass on the ticket's text, untrusted till the human's go;
  // a tracker's or a builder's proposal gets one by the human's click alone (view.run, view.open).
  const viewsAt = (r: ItemRow, at: 'gate' | 'accept') => {
    if (cx.down || (at === 'gate' && r.source !== 'human' && r.source !== 'chat')) return
    for (const [name, v] of Object.entries(viewsOf(r.project)))
      if (v.at?.includes(at)) void viewRun(r, name).catch(() => {})
  }
  // A move into the gate runs its gate views; one out of it drops their worktree.
  const gateViews = (project: ProjectId, key: string, from: Place | null, to: Place) => {
    if (cx.down) return // deferred past the move: the db may be closed by now
    const r = get(project, key)
    if (!r) return
    if (inGate(to) && !inGate(from) && atGate(placeOf(r))) viewsAt(r, 'gate')
    else if (inGate(from) && !inGate(to) && r.view_dir && !atGate(placeOf(r))) {
      store.dropViewDir(project, key)
      void dropDir(project, r.view_dir)
    }
  }
  async function viewOpen(p: { project: ProjectId; key: string; name: string }): Promise<{ port: number }> {
    const r = must(p.project, p.key)
    const gone = atGate(placeOf(r)) && !(r.view_dir && existsSync(r.view_dir)) // its gate worktree gone: built again
    if (gone || viewStates(r.views).find((x) => x.name === p.name)?.state !== 'ready') {
      const s = await viewRun(r, p.name)
      if (s.state === 'failed') throw new Error(`${p.name} failed: ${s.log ?? ''}`)
    }
    const now = must(p.project, p.key),
      w = now.workspace ? db.workspace(now.workspace) : null,
      dir = atGate(placeOf(now)) ? now.view_dir : w?.dir
    if (!dir) throw new Error(`no directory for ${p.name}`)
    return {
      port: await views.serve(
        p.project,
        dir,
        p.name,
        !atGate(placeOf(now)) && w?.port !== undefined ? w.port + 9 : undefined,
      ),
    }
  }
  // The run's product decision that the list shows (factory.list's decisions): rulingOf.
  const ruledOf = (r: ItemRow): WaitFacts['decision'] => {
    const { openOf, decisionOf } = mods()
    return rulingOf(store.decisionsOn(r).filter(openOf).map(decisionOf)) ?? null
  }
  // The run's chats as the wire has them, from its bindings: a reviewer's agent is its binding's, the builder's the
  // run's (authorOf), any other the chat's own. A builder whose chat is gone stays, by its agent alone.
  const chatsShown = (r: ItemRow, cs: ShownChat[]): ItemChat[] => {
    const gone = r.builder_agent && !cs.some((c) => c.role === 'builder'),
      none = { role: 'builder', seat: 0, session: null, agent: null, own: null, fallback: null } as const
    return [...(gone ? [none] : []), ...cs].flatMap(({ role, seat, session, agent, own, fallback }) => {
      const ran = role === 'builder' && (session || r.builder_agent) ? authorOf(r, 'picked', null)?.agent : null,
        who = agent ?? ran ?? own
      return who ? [{ role, seat, agent: who, ...(session && { session }), ...(fallback && { fallback }) }] : []
    })
  }
  // The item as shown: its acceptor as the settings say now till it is delivered; agents' text redacted again.
  // light: no verdict and no document result, a query each (factory.counts reads neither).
  const view = (
    r: ItemRow,
    light = false,
    cs = store.chatsOf(r),
    decision = ruledOf(r),
    late = store.defectsOn(r),
  ): FactoryItem => {
    const c = config(r.project) ?? DEFAULTS,
      seats = mods().seatsNow(r, c)
    const shown = toItem(
      { ...r, acceptor: placeOf(r) === 'accept' || placeOf(r) === 'accepted' ? r.acceptor : mods().acceptorOf(r) },
      chatsShown(r, cs),
      light ? undefined : verdictOf(r),
      !light && isDoc(r) ? resultOf(r) : null,
    )
    const steps = stepsOf(
      r,
      {
        ...lineFacts(r, c),
        verdict: shown.verdict?.pass ?? null,
        checkFailed: shown.why?.code === 'checkFailed',
      },
      cx.stepsIn(r),
    )
    const i = { ...shown, steps, ...(inRound(r) && { review: { round: r.round, seat: r.seat, seats } }) }
    const q = askingOf(r.asking),
      d = r.dispute ? (JSON.parse(r.dispute) as Dispute) : null
    // the chat at work now: a reviewer's only in its open round
    const at = placeOf(r),
      active = isJudging(at) && !isOwn(at) ? inRound(r) && reviewerOf(i) : at === r.step && stepChatOf(i)
    const role = q && r.answer == null && !q.product ? q.to : mods().accepting(r)
    const product = q?.product || d?.product || r.asked?.startsWith('product:') ? store.product(i.project) : null
    const asked = product && store.decision(product.decision ?? 0)
    const limit = [
      active && active.session,
      role && mods().roleOf(r, role)?.id,
      asked?.outcome === 'asked' && asked.key === i.key && product?.session,
    ].flatMap((id) => {
      const limit = id && sessions.limitOf(id)
      const s = limit && id ? db.get(id) : null
      return s && limit ? [{ ...limit, session: s.id, agent: s.agent }] : []
    })[0]
    const suspect = suspectOf(late),
      gate = at === 'proposed' && !q && !d,
      said = r.hold || q || d || gate ? store.adviceOn(r) : null,
      advice = gate && said?.did ? null : said // clarified: it was on the text before
    const amended = settings.redactStored(amendsOf(r))
    return {
      ...i,
      ...(amended.length && { amended }),
      waits: waitsOf({
        ...i,
        hold: r.hold,
        own: r.hold && !isDoc(r) ? settings.redactStored(ownAsked(r)) : null,
        advice: settings.redactStored(advice && adviceOf(advice)),
        holdWhy: whyOf(r.hold_why),
        asks: asksOf(r, cx.stepsIn(r), config(r.project)?.product?.role),
        ver: r.ver,
        busy: !!mods().prGoing(r),
        asking: q && { ...askShown(q, settings.redactStored), answered: r.answer != null },
        dispute: d && { ...d, why: settings.redactStored(d.why), evidence: settings.redactStored(d.evidence) },
        ask: askOf(r.ask),
        watch: r.watch,
        report: !!r.report,
        blocked: !!r.blocked,
        waitUntil: r.wait_until,
        limit: limit ?? null,
        merges: cx.walks(r, 'merge'),
        mergeWhy: whyOf(r.merge_why),
        releaseWhy: whyOf(r.release_why),
        decision,
        defect: suspect ? { ...suspect, subject: settings.redactStored(suspect.subject) } : null,
      }),
      // reviewers: its seats (a document's at least one), the count its review line and its class tip both show
      limits: {
        ...limitsOf(r, c),
        reviewers: seats,
      },
      ...(switches(r.project).blocking?.includes(r.key) && { unsettled: true }),
    }
  }
  // A list's items, of one project or all: their bindings and late defects read in one query each, their rulings in ds (the list's decisions).
  const listView = (rs: ItemRow[], ds: FactoryDecision[], project?: ProjectId, light = false) => {
    const matters = ds.filter((d) => !d.question).toReversed(), // ds is by id: the newest first
      ruled = Map.groupBy(matters, (d) => `${d.project}\n${d.key}\n${d.run}`)
    const late = Map.groupBy(store.defectsIn(project), (d) => `${d.project}\n${d.key}\n${d.run}`)
    const by = new Map<string, ShownChat[]>()
    for (const b of store.chatsIn(project)) {
      const k = `${b.project}\n${b.key}`
      by.set(k, [...(by.get(k) ?? []), b])
    }
    return rs.map((r) =>
      view(
        r,
        light,
        by.get(`${r.project}\n${r.key}`) ?? [],
        rulingOf(ruled.get(`${r.project}\n${r.key}\n${r.run}`) ?? []) ?? null,
        late.get(`${r.project}\n${r.key}\n${r.run}`) ?? [],
      ),
    )
  }
  return {
    api: {
      // protocol.ts view.run and view.open, on an item.
      viewRun: (p: { project: ProjectId; key: string; name: string }) => viewRun(must(p.project, p.key), p.name),
      viewOpen,
    },
    view: (r: ItemRow) => view(r), // one argument: a map's index is no light
    lightView: (r: ItemRow, ruled = false) => view(r, true, store.chatsOf(r), ruled ? ruledOf(r) : null),
    listView,
    viewsAt,
    gateViews,
    dropDir,
  }
}
