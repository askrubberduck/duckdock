// What happens on GitHub and GitLab that starts an automation. hostd asks each repository for its last changed items
// once a minute, through the host's own login: it needs no webhook and no open port. What it saw is kept, so a restart
// or a sleep loses nothing; the first look at a repository starts nothing. A push that an automation's chat made starts
// none, nor does an issue that one filed as a ticket, else one would go round for ever.
import { ttlCache } from '../../lib/cache.ts'
import { errorHead } from '../../lib/redact.ts'
import { checkBranch, git, gitLimits, netEnv, refSha, tryGit } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import {
  type Automation,
  type AutomationEvent,
  type AutomationPlace,
  type AutomationRun,
  type ForgeItem,
  forgeMark,
  type ForgeSource,
  HostError,
  type ItemKind,
  itemRef,
  kindsOf,
  originKey,
  type Params,
  type Project,
  type Result,
  type RunItem,
} from '../../protocol.ts'
import { ISSUE_PREFIX } from '../../trackers/shared.ts'
import type { Db } from '../db.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'
import type { AutomationStore } from './store.ts'
import { TEXT } from './watch.ts'

const MENU = 30 // the items that the human may pick from
const COMMENT = 60_000 // characters; GitHub takes 65536
// Those that start again once the item left and came back.
const RETURNS: readonly ForgeSource['event'][] = ['pr-review', 'label-added']
// Those that a push brings.
const PUSHED: readonly ForgeSource['event'][] = ['pr-new', 'pr-pushed', 'pr-checks']
export const forgeOf = (a: Automation) => a.sources.find((s) => s.kind === 'forge')

export type Marks = Record<string, string> // by the item, the mark that it last had (forgeMark)
// since: when the automation was turned on. An item that comes into the page for the first time and is older is no news:
// any change brings it there. ponytail: so its first event is lost, but for a label where the forge tells its time.
export function newsOf(s: ForgeSource, was: Marks | null, items: readonly ForgeItem[], since: number) {
  const marks = { ...was },
    news: ForgeItem[] = []
  for (const x of items) {
    const k = `${x.kind}:${x.id}`,
      mark = forgeMark(s, x),
      old = was?.[k]
    const at =
      (s.event === 'pr-merged' ? x.pr?.merged : s.event === 'label-added' && x.labeled?.[s.label!.toLowerCase()])
      || x.at
    if (was && mark && mark !== old && (old !== undefined || at >= since)) news.push(x)
    delete marks[k] // the last seen go last
    marks[k] = mark || RETURNS.includes(s.event) ? mark : (old ?? '')
  }
  return { marks, news: news.toSorted((a, b) => a.updated - b.updated) }
}

// The commits made in a worktree since began, not those that a pull or a checkout brought there.
export async function madeSince(dir: string, began: string) {
  const [all, log] = await Promise.all([
    tryGit(dir, ['rev-list', '--max-count=200', `${began}..HEAD`]),
    tryGit(dir, ['log', '-g', '--max-count=500', '--format=%H %gs', 'HEAD']),
  ])
  const made = new Set(log?.split('\n').flatMap((x) => (MADE.test(x) ? [x.slice(0, x.indexOf(' '))] : [])))
  return (all ?? '').split('\n').filter((x) => made.has(x))
}
const MADE = /^\w+ (commit|cherry-pick|revert|am\b|.*\((pick|reword|edit|squash|fixup|continue)\)|.*Merge made)/

// GitLab, and bots on GitHub, take a line that starts with a slash as a command of the one who writes.
const noCommands = (text: string) => text.replace(/^(\s*)\//gm, '$1\\/')

type Told = { place: AutomationPlace; event: Pick<AutomationEvent, 'text' | 'item'> }
export function createForge(o: {
  db: Db
  settings: Settings
  sessions: Sessions
  store: AutomationStore
  stopped: () => boolean
  fire: (a: Automation, e: AutomationEvent, places: AutomationPlace[]) => void
  changed: () => void // a repository was looked at
}) {
  const { db, settings, sessions, store } = o
  const pages = ttlCache<Promise<ForgeItem[]>>(limits.automationForgeMs, 100)
  const cxOf = (p: Project) => ({ ...settings.forge(p.id, p.path, settings.hostEnv().env, true) })
  const clean = (e: unknown) => {
    if (e instanceof HostError) throw e
    throw new Error(errorHead(e, (x) => settings.redact(x, settings.hostEnv().secrets)))
  }
  const page = (p: Project, kind: ItemKind, refresh?: boolean) =>
    pages.once(`${p.id}/${kind}`, refresh, () => {
      const { f, cx } = cxOf(p)
      return f.recent(cx, kind).catch(clean)
    })
  const at = async (place: Pick<Extract<AutomationPlace, { kind: 'repo' }>, 'origin'>) =>
    (await sessions.projectMatch({ origin: place.origin }))[0]

  const brief = ({ kind, id, title, url, pr, me, team }: ForgeItem): RunItem => ({
    kind,
    id,
    title: settings.redact(title),
    url,
    ...(pr?.own && (me || team) && { pr: { head: pr.head, base: pr.base, crossRepo: pr.crossRepo } }),
  })
  // text: its first line names the item in the journal; the rest is for the agent.
  function told(p: Project, x: ForgeItem) {
    const all = [
      `${p.name} ${itemRef(x)} · ${x.title.replace(/\s+/g, ' ').trim()}`,
      x.url,
      `Author: ${x.author}`,
      x.pr && `Branch: ${x.pr.head}, into ${x.pr.base}\nCommit: ${x.pr.sha}`,
      x.pr
        && !brief(x).pr
        && 'The worktree is on the base branch: duckdock cannot tell that only a member of the repository changes this code.',
      x.labels.length && `Labels: ${x.labels.join(', ')}`,
      x.body && `\n${x.body}`,
    ]
    return { text: settings.redact(all.filter(Boolean).join('\n')).slice(0, TEXT).toWellFormed(), item: brief(x) }
  }

  // Whether an automation's run made the commit: one that ended with it, or one at work in a chat now.
  async function ours(sha: string) {
    if (store.left(sha)) return true
    for (const { session, began } of store.begun()) {
      const dir = db.get(session)?.workspace.dir
      if (dir && (await madeSince(dir, began)).includes(sha)) return true
    }
    return false
  }

  // An issue that an automation filed there. filing: one is being filed, and has no key yet.
  const onRepo = (r: AutomationRun, origin: string) =>
    r.place.kind === 'repo' && originKey(r.place.origin) === originKey(origin)
  const filed = (p: Project, x: ForgeItem, origin: string) => {
    const { kind } = cxOf(p).f
    return (
      x.kind === 'issue'
      && (kind === 'github' || kind === 'gitlab')
      && store.madeTicket(`${ISSUE_PREFIX[kind]}-${x.id}`).some((r) => onRepo(r, origin))
    )
  }
  const filing = (origin: string) =>
    store
      .active()
      .some(
        (r) =>
          r.state === 'starting'
          && onRepo(r, origin)
          && store.all().some(({ spec }) => spec.id === r.automation && spec.action.kind === 'ticket'),
      )

  // One look at each repository that is due, and at once for an automation that has none yet.
  const next = new Map<string, number>()
  async function round() {
    const watching = store.all().flatMap((k) => {
      const s = k.spec.on ? forgeOf(k.spec) : undefined
      return s ? k.spec.places.flatMap((place) => (place.kind === 'repo' ? [{ k, s, place }] : [])) : []
    })
    for (const [key, all] of Map.groupBy(watching, (x) => JSON.stringify(x.place))) {
      if (o.stopped()) return
      if (Date.now() < (next.get(key) ?? 0) && all.every((x) => store.looked(x.k.spec.id, x.place))) continue
      let wait = limits.automationForgeMs
      const now = Date.now()
      try {
        const { place } = all[0]!,
          p = await at(place)
        if (!p) throw new Error('this host has no such project')
        const kinds = [...new Set(all.flatMap((x) => kindsOf(x.s.event)))],
          got = new Map(await Promise.all(kinds.map(async (kind) => [kind, await page(p, kind, true)] as const)))
        if (got.has('issue') && filing(place.origin)) {
          next.set(key, now + wait)
          continue
        }
        for (const { k, s } of all) {
          const was = store.looked(k.spec.id, place),
            { marks, news } = newsOf(
              s,
              was?.marks ?? null,
              kindsOf(s.event).flatMap((kind) => got.get(kind)!),
              k.since,
            )
          const fresh: ForgeItem[] = []
          for (const x of news)
            if (!filed(p, x, place.origin) && !(x.pr && PUSHED.includes(s.event) && (await ours(x.pr.sha))))
              fresh.push(x)
          if (o.stopped()) return
          store.transaction(() => {
            if (!store.saw(k, place, { at: now, marks })) return // changed or turned off meanwhile
            for (const x of fresh)
              o.fire(k.spec, { source: 'forge', key: `${s.event}:${x.url}:${x.updated}`, at: now, ...told(p, x) }, [
                place,
              ])
          })
        }
      } catch (e) {
        if (o.stopped()) return
        wait *= 5
        for (const { k, place } of all) store.saw(k, place, { error: errorHead(e, settings.redact) })
      }
      next.set(key, now + wait)
      o.changed()
    }
  }
  let going = false

  // What the source would start for now, in each of the repositories that this host has.
  async function items(s: ForgeSource, origins: readonly string[]) {
    const all = await Promise.all(
      origins.map(async (origin) => {
        const p = await at({ origin })
        if (!p) return []
        const xs = (await Promise.all(kindsOf(s.event).map((kind) => page(p, kind)))).flat()
        return xs.filter((x) => forgeMark(s, x)).map((x) => ({ origin, p, x }))
      }),
    )
    return all.flat().toSorted((a, b) => b.x.updated - a.x.updated)
  }

  return {
    tick() {
      if (going) return
      going = true
      void round()
        .catch((e: Error) => o.stopped() || console.error(`duckdock hostd: automation: ${e.message}`))
        .finally(() => (going = false))
    },
    items: async (p: Params<'automation.items'>): Promise<Result<'automation.items'>> => ({
      items: (await items(p.source, p.repos)).slice(0, MENU).map(({ origin, x }) => ({ origin, ...brief(x) })),
    }),
    // The human's own run: for the item that they picked, else for the newest one in each place.
    async picked(a: Automation, s: ForgeSource, want: Params<'automation.run'>['item']): Promise<Told[]> {
      const all = await items(
        s,
        a.places.flatMap((x) => (x.kind === 'repo' && (!want || want.origin === x.origin) ? [x.origin] : [])),
      )
      return a.places.flatMap((place) => {
        const hit = all.find(
          ({ origin, x }) =>
            place.kind === 'repo' && place.origin === origin && (!want || (x.kind === want.kind && x.id === want.id)),
        )
        return hit ? [{ place, event: told(hit.p, hit.x) }] : []
      })
    },
    // A PR's head as it is now, fetched into the project. branch, base: as origin's, where the fetch of them worked.
    async head(p: Project, n: string, { head, base, crossRepo }: NonNullable<RunItem['pr']>, run: number) {
      const { f, cx } = cxOf(p),
        remote = settings.remote(p.id),
        ref = `refs/duckdock/run-${run}`,
        env = netEnv(cx.env)
      const get = async (b: string) => {
        await checkBranch(p.path, b)
        const got = await tryGit(
          p.path,
          ['fetch', '-q', remote, `+refs/heads/${b}:refs/remotes/${remote}/${b}`],
          env,
          gitLimits.callMs,
        )
        return got === null ? undefined : b
      }
      await checkBranch(p.path, head)
      try {
        await git(p.path, ['fetch', '-q', remote, `+${f.refspec(Number(n), head)}:${ref}`], env, gitLimits.callMs)
        const sha = await refSha(p.path, ref)
        if (!sha) throw new Error(`PR #${n} has no head`)
        return { sha, base: (await get(base)) ?? null, branch: crossRepo ? undefined : await get(head) }
      } finally {
        await tryGit(p.path, ['update-ref', '-d', ref])
      }
    },
    // The answer of a run's chat, as the human's comment on its PR or issue.
    async answer({ place, item }: AutomationRun, text: string) {
      const p = place.kind === 'repo' && (await at(place))
      if (!p || !item || item.kind === 'release') return
      const { f, cx } = cxOf(p),
        body = noCommands(settings.redact(text)).slice(0, COMMENT).toWellFormed()
      await (item.kind === 'pr' ? f.comment(cx, item.id, body, true) : f.issueComment(cx, Number(item.id), body)).catch(
        clean,
      )
    },
  }
}
export type Forge = ReturnType<typeof createForge>
