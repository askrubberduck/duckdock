// The mock's automations on each host, as hostd's: the last list it was sent, its journal, and the human's own runs. No
// clock starts one: a schedule only says its next time.
import { nextDue, nextTimes, standsStill } from '../../hostd/automation/policy.ts'
import { Duration } from '../../lib/time.ts'
import {
  type Automation,
  type AutomationHere,
  type AutomationId,
  type AutomationPlace,
  type AutomationRun,
  type ForgeItem,
  forgeMark,
  type ForgeSource,
  type Helper,
  HostError,
  itemRef,
  kindsOf,
  type MachineId,
  type Note,
  originKey,
  RUN_ACTIVE,
  RUN_RAN,
  type RunItem,
  samePlace,
  settled,
} from '../../protocol.ts'
import { asAutomationId } from '../../protocol/ids.ts'
import { EDITOR } from './helpers.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { mockLimits } from './seed.ts'

const DEMO = { kind: 'repo', origin: 'git@github.com:me/demo.git' } as const,
  APP = { kind: 'repo', origin: 'git@github.com:me/app.git' } as const
const RAN: readonly string[] = RUN_RAN
const id = (n: number) => asAutomationId(`00000000-0000-4000-8000-00000000000${n}`)
const daily = (cron: string) => [{ kind: 'schedule' as const, cron, tz: 'UTC' }]
const chat = (prompt: string) => ({
  kind: 'chat' as const,
  prompt,
  agent: 'claude' as const,
  permission: 'auto' as const,
})
// One of each state that the screen shows. local: the library's machine.
export const seedAutomations = (local: MachineId): Automation[] => [
  {
    id: id(1),
    name: 'Review of new PRs',
    on: true,
    sources: [{ kind: 'forge', event: 'pr-pushed', author: 'team' }],
    hosts: { kind: 'machines', ids: [local] },
    places: [DEMO],
    action: chat('Look at the new pull requests. For each risk, name the file and suggest a test.'),
  },
  {
    id: id(2),
    name: 'Build of the app',
    on: true,
    sources: daily('15 * * * *'),
    hosts: { kind: 'all' },
    places: [APP],
    action: { kind: 'run', exec: { scripts: ['test'] } },
  },
  {
    id: id(3),
    name: 'Morning digest',
    on: true,
    sources: daily('0 9 * * 1-5'),
    hosts: { kind: 'machines', ids: [local] },
    places: [DEMO],
    action: chat('Collect the changes of the last day.'),
    memory: true,
  },
  {
    id: id(6),
    name: 'Look at a failed script',
    on: true,
    sources: [{ kind: 'duckdock', event: 'script-failed' }],
    hosts: { kind: 'machines', ids: [local] },
    places: [DEMO],
    action: chat('Find why the script failed. Do not change the code.'),
  },
  {
    id: id(4),
    name: 'Clean the cache',
    on: false,
    sources: daily('0 3 * * 5'),
    hosts: { kind: 'all' },
    places: [{ kind: 'own' }],
    action: { kind: 'run', exec: { command: 'bun pm cache rm' } },
  },
  {
    id: id(5),
    name: 'Weekly report',
    on: false,
    sources: daily('0 17 * * 5'),
    hosts: { kind: 'machines', ids: [local] },
    places: [DEMO],
    action: chat('Write a report of the week from the merged pull requests.'),
    draft: 'b004' as never,
  },
]
// What the digest's runs and the foreman remember in the running app.
export const seedNotes = (): Record<string, Note[]> => {
  const at = (days: number) => Date.now() - days * Duration.Day
  const n = (id: number, kind: Note['kind'], text: string, x: Partial<Note> = {}): Note => ({
    ...{ id, line: id, kind, text, by: 'agent', at: at(4) },
    ...x,
  })
  return {
    [`local/automation/${id(3)}`]: [
      n(1, 'order', 'Write the digest in two lines: what changed, and what you need from me.', { by: 'human' }),
      n(2, 'fact', 'The checks take about 8 minutes.', { at: at(9), gone: at(1) }),
      n(3, 'decision', 'We do not update React before 20.1.', { at: at(2), ends: 'React 20.1 is out' }),
      n(4, 'fact', 'The checks take about 14 minutes. After 25 minutes they hang.', { line: 2, at: at(1) }),
    ],
    [`local/helper/${EDITOR}`]: [
      n(8, 'order', 'Write the notes in two languages.', { by: 'human' }),
      n(9, 'decision', 'The notes leave out changes of tests.', { at: at(2) }),
      n(12, 'view', 'The notes sell the work too low: people ask about payments first, and we put them last.', {
        at: at(1),
      }),
      n(13, 'plan', 'Propose an order of the notes by what people ask about. Then check the links on the site.', {
        at: at(1),
      }),
      n(10, 'fact', 'The release goes out on Thursday.', { at: at(3) }),
      n(11, 'fact', 'The site takes the notes from the tag.', { at: at(6) }),
    ],
    'local/foreman/p1': [
      n(5, 'decision', 'Does the shop have a test account? Not yet', { by: 'human', at: at(5) }),
      n(7, 'decision', 'The export is CSV only. Nobody asked for PDF.', { by: 'human', at: at(0.1), task: 'ENG-168' }),
      n(6, 'order', 'Propose no release before January.', { by: 'human', until: Date.now() + 9 * Duration.Day }),
    ],
  }
}
// What the repositories have now, by origin.
const ITEMS: readonly (Pick<ForgeItem, 'kind' | 'id' | 'title' | 'labels' | 'me' | 'team'> & {
  origin: string
  base?: string
  failed?: boolean
})[] = [
  {
    origin: DEMO.origin,
    kind: 'pr',
    id: '42',
    title: 'Log every request',
    labels: ['duck'],
    me: true,
    team: true,
  },
  {
    origin: APP.origin,
    kind: 'pr',
    id: '118',
    title: 'Drop the old queue',
    labels: [],
    me: false,
    team: true,
    failed: true,
  },
  {
    origin: DEMO.origin,
    kind: 'pr',
    id: '41',
    title: 'Add a logger module',
    labels: [],
    me: false,
    team: false,
    base: 'next',
  },
  {
    origin: DEMO.origin,
    kind: 'issue',
    id: '39',
    title: 'The log has no time',
    labels: ['duck'],
    me: false,
    team: false,
  },
  { origin: APP.origin, kind: 'issue', id: '112', title: 'The queue stops', labels: [], me: false, team: true },
  { origin: DEMO.origin, kind: 'release', id: 'v1.2.0', title: 'v1.2.0', labels: [], me: true, team: true },
]
const itemOf = ({ origin, base = 'main', failed = false, ...x }: (typeof ITEMS)[number]): ForgeItem => ({
  ...x,
  url: `https://github.com/${origin.replace(/^.*:|\.git$/g, '')}/${x.kind === 'pr' ? 'pull' : x.kind === 'issue' ? 'issues' : 'releases/tag'}/${x.id}`,
  body: '',
  author: 'me',
  open: true,
  at: 0,
  updated: 0,
  ...(x.kind === 'pr' && {
    pr: {
      head: `feat-${x.id}`,
      base,
      sha: x.id,
      crossRepo: false,
      own: true,
      draft: false,
      asked: x.team && !x.me,
      failed,
    },
  }),
})
const textOf = (project = '', x: ForgeItem) => `${project} ${itemRef(x)} · ${x.title}`
const briefOf = ({ kind, id, title, url }: ForgeItem): RunItem => ({ kind, id, title, url })
const fitting = (s: ForgeSource, repos: readonly string[]) =>
  ITEMS.filter((x) => repos.some((r) => originKey(r) === originKey(x.origin)) && kindsOf(s.event).includes(x.kind))
    .map((x) => ({ origin: repos.find((r) => originKey(r) === originKey(x.origin))!, x: itemOf(x) }))
    .filter(({ x }) => forgeMark(s, x))
type Seed = Pick<AutomationRun, 'state'> & Partial<Pick<AutomationRun, 'skip' | 'note'>>
const OK: Seed = { state: 'ok', note: 'Done. Nothing blocks the merge.' },
  IDLE: Seed = { state: 'skipped', skip: 'nothing' },
  BAD: Seed = { state: 'error', note: 'test: exit 1\nerror: Cannot find module "vite"' }
// Newest first, an hour apart.
const SEEDS = new Map<AutomationId, Seed[]>([
  [id(1), [OK, IDLE, IDLE, IDLE, IDLE, { state: 'unknown' }, OK, OK]],
  [id(2), [BAD, BAD, BAD, OK]],
  [id(3), [OK, OK]],
  [id(4), [OK]],
  [id(6), [OK, OK]],
])

export function createAutomations(cx: Deps, mods: () => Ctx) {
  type Here = { specs: Automation[]; runs: AutomationRun[]; seeded: Set<AutomationId> }
  const all = new Map<string, Here>()
  const of = (host: string) =>
    all.get(host) ?? (all.set(host, { specs: [], runs: [], seeded: new Set() }), all.get(host)!)
  let last = 0
  const changed = (host: string) => cx.emit({ type: 'automations', host })
  const projectAt = (host: string, p: AutomationPlace) =>
    p.kind === 'repo'
      ? cx.H(host).projects.find((x) => x.approvedOrigin && originKey(x.approvedOrigin) === originKey(p.origin))
      : cx.H(host).projects.find((x) => p.kind === 'folder' && x.path === p.path)
  const ran = (h: Here, a: AutomationId, p: AutomationPlace) =>
    h.runs
      .filter((r) => r.automation === a && samePlace(r.place, p) && RAN.includes(r.state))
      .toSorted((x, y) => y.id - x.id)

  function seed(host: string, h: Here) {
    const top = Math.floor(Date.now() / Duration.Hour) * Duration.Hour
    for (const a of h.specs) {
      const rows = SEEDS.get(a.id)
      if (!rows || h.seeded.has(a.id)) continue
      h.seeded.add(a.id)
      for (const [i, x] of [...rows.entries()].reverse())
        for (const place of a.places) {
          const at = top - i * Duration.Hour,
            here = place.kind === 'own' || projectAt(host, place),
            [s] = a.sources,
            hit = s?.kind === 'forge' && place.kind === 'repo' ? fitting(s, [place.origin])[0] : undefined
          h.runs.push({
            id: ++last,
            automation: a.id,
            ...(hit
              ? {
                  source: 'forge',
                  key: `${hit.x.url}:${at}`,
                  text: textOf(projectAt(host, place)?.name, hit.x),
                  item: briefOf(hit.x),
                }
              : s?.kind === 'duckdock'
                ? { source: 'duckdock', key: `script-failed:${at}`, text: 'demo · test: exit 1' }
                : { source: 'schedule', key: `schedule:${at}` }),
            at,
            place,
            ...(here
              ? { ...x, startedAt: at, endedAt: at + 90_000 }
              : { state: 'skipped', skip: 'place', endedAt: at }),
          })
        }
    }
  }
  // A chat of its own in a new worktree, as hostd makes it; the rest ends by itself.
  function start(host: string, a: Automation, r: AutomationRun) {
    const p = projectAt(host, r.place)
    const end = (x: Partial<AutomationRun>) => (Object.assign(r, x, { endedAt: Date.now() }), changed(host))
    if (r.place.kind !== 'own' && !p) return Object.assign(r, { state: 'skipped', skip: 'place', endedAt: Date.now() })
    Object.assign(r, { state: 'running', startedAt: Date.now() })
    if (a.action.kind !== 'chat' || !p)
      return void setTimeout(() => end({ state: 'ok', note: 'done' }), 1000 / mockLimits.speed)
    const { prompt, plan = false, host: to, sandbox, pool, helper: by } = a.action
    let own: Pick<Helper, 'agent' | 'permission'> = a.action
    if (by)
      try {
        own = mods().helperAt(host, by, p.id)
      } catch {
        return end({ state: 'skipped', skip: 'helper' })
      }
    const { agent, permission } = own,
      box = { ...(to && { host: to }), ...(sandbox && { sandbox: true as const }), ...(pool && { pool }) },
      w = cx.call(host, 'workspace.create', { project: p.id, mode: p.git ? 'worktree' : 'folder' }),
      s = cx.call(host, 'session.create', { workspace: w.id, agent, permission, plan, prompt, box, helper: by })
    Object.assign(r, { session: s.id, workspace: w.id })
    const look = () => {
      const x = cx.H(host).sessions.find((y) => y.id === s.id)
      if (x && !settled(x.status)) return void setTimeout(look, 500)
      end({ state: x?.status === 'error' ? 'error' : 'ok', note: x?.said })
    }
    setTimeout(look, 500)
  }

  return {
    'automation.sync': (host, p) => {
      mods().fromHub(host)
      const h = of(host)
      h.specs = p.automations
      h.runs = h.runs.filter((r) => h.specs.some((a) => a.id === r.automation))
      seed(host, h)
      changed(host)
      return {}
    },
    'automation.next': (_, p) => ({ times: nextTimes(p, Date.now(), 3) }),
    'automation.runs': (host, p) => {
      const h = of(host),
        mine = h.runs.filter((r) => p.id === undefined || r.automation === p.id).toSorted((a, b) => b.id - a.id),
        active: readonly string[] = RUN_ACTIVE
      return {
        automations: h.specs
          .filter((a) => p.id === undefined || a.id === p.id)
          .map((a): AutomationHere => {
            const looks = a.on && a.sources[0]?.kind === 'forge'
            const next = Math.min(
              ...(a.on ? a.sources.flatMap((s) => (s.kind === 'schedule' ? (nextDue(s, Date.now()) ?? []) : [])) : []),
            )
            return {
              id: a.id,
              ...(next < Infinity && { next }),
              ...(looks && { looked: Date.now() - Duration.Minute }),
              stopped: a.places.filter((x) => standsStill(ran(h, a.id, x))),
            }
          }),
        runs: structuredClone(
          p.id !== undefined
            ? mine.slice(0, p.limit ?? 100)
            : mine.filter(
                (r, i) =>
                  active.includes(r.state)
                  || mine.findIndex(
                    (x) =>
                      x.automation === r.automation
                      && samePlace(x.place, r.place)
                      && (x.state === 'skipped') === (r.state === 'skipped')
                      && !active.includes(x.state),
                  ) === i,
              ),
        ),
      }
    },
    'automation.items': (host, p) => ({
      items: fitting(
        p.source,
        p.repos.filter((origin) => projectAt(host, { kind: 'repo', origin })),
      ).map(({ origin, x }) => ({ origin, ...briefOf(x) })),
    }),
    'automation.run': (host, p) => {
      const h = of(host),
        a = h.specs.find((x) => x.id === p.id)
      if (!a) throw new HostError('absent', `no automation ${p.id} on this host`)
      const at = Date.now(),
        key = `manual:${p.rid ?? crypto.randomUUID()}`
      if (h.runs.some((r) => r.automation === a.id && r.key === key)) return {}
      const [s] = a.sources,
        had = h.runs.length
      for (const place of a.places) {
        const fits = s?.kind === 'forge' && place.kind === 'repo' ? fitting(s, [place.origin]) : [],
          hit = fits.find(
            (x) => !p.item || (x.origin === p.item.origin && x.x.kind === p.item.kind && x.x.id === p.item.id),
          )
        if (s?.kind === 'forge' && !hit) continue
        const of = hit && { text: textOf(projectAt(host, place)?.name, hit.x), item: briefOf(hit.x) }
        const r: AutomationRun = {
          id: ++last,
          automation: a.id,
          source: 'manual',
          key,
          at,
          place,
          state: 'queued',
          ...of,
        }
        h.runs.push(r)
        start(host, a, r)
      }
      if (h.runs.length === had) throw new HostError('absent', 'nothing matches this automation now')
      changed(host)
      return {}
    },
  } satisfies Partial<Handlers>
}
