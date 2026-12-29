// The mock's helpers on each host, by hostd's rules (hostd/helpers.ts, hostd/bot-chats.ts).
import { asAutomationId, asHelperId, asProjectId } from '../../ids.ts'
import {
  type FileRef,
  fitHelper,
  type Helper,
  type HelperId,
  type HelperState,
  HostError,
  callsBots,
  type ImageRef,
  type KitHelper,
  type ProjectId,
  type Session,
  titleOf,
  keepPick,
  worksIn,
} from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { mockLimits, project as folder, rid, session, type Step, workspace } from './seed.ts'

type HelperHandlers = Pick<Handlers, `helper.${string}` & keyof Handlers>
type HelperSeed = { host: string; today: number; x: Helper }
export const EDITOR = asHelperId('5e1f0000-0000-4000-8000-000000000001')
export const SECURITY = asHelperId('5e1f0000-0000-4000-8000-000000000002')
export const PRODUCT = asHelperId('5e1f0000-0000-4000-8000-000000000003')
const one = (host: string, today: number, x: Omit<Helper, 'agent'>): HelperSeed => ({
  ...{ host, today },
  x: { agent: 'claude', ...x },
})
const kit = (file: string, name: string, prompt: string): KitHelper => ({
  ...{ kit: 'vk-base', file, name, prompt },
  sha: file.padEnd(64, '0'),
})
const KITS: KitHelper[] = [
  kit(
    'design',
    'Design',
    'Check the screen by the project’s design system: the spacing, the words on the buttons, the empty state, the error.',
  ),
  kit('texts', 'Texts', 'Check the texts.\nOne idea a sentence.\nName the one who acts.\nNo internal words.'),
]
// The running app's.
export const seedHelpers = (): HelperSeed[] => [
  one('local', 1.2, {
    id: EDITOR,
    name: 'Editor',
    prompt:
      'Write the release notes. Collect the tasks that reached the main branch after the last release. One sentence for each task, without numbers.',
    projects: [asProjectId('p1')],
    permission: 'ask',
    model: 'opus',
  }),
  one('local', 0.4, {
    id: SECURITY,
    name: 'Security',
    prompt: 'Check whether a decision opens access to data or secrets.',
    permission: 'ask',
    model: 'sonnet',
    maxUsd: 2,
    kinds: ['review', 'gate'],
  }),
  one('local', 1, {
    id: PRODUCT,
    name: 'Product',
    prompt: 'Check whether the task solves the client’s problem. Name what is missing and what can wait.',
    permission: 'auto',
    model: 'sonnet',
    maxUsd: 1,
    kinds: ['review'],
  }),
  one('local', 0, {
    id: asHelperId('5e1f0000-0000-4000-8000-000000000004'),
    name: 'Texts',
    prompt: 'Check the texts.\nOne idea a sentence.',
    projects: [asProjectId('p1')],
    permission: 'ask',
    model: 'sonnet',
    from: { kit: 'vk-base', file: 'texts', sha: '0'.repeat(64) }, // the kit changed it since
  }),
]
// Friday, 17:00.
const FRIDAY = { kind: 'schedule' as const, cron: '0 17 * * 5', tz: Intl.DateTimeFormat().resolvedOptions().timeZone }
const PROMPT = 'Every Friday tell me what changed in the project.'
export function createHelpers(cx: Deps, mods: () => Ctx, seed: readonly HelperSeed[] = []) {
  const kept = new Map<string, Helper[]>()
  for (const { host, x } of seed) kept.set(host, [...(kept.get(host) ?? []), x])
  const states = new Map<HelperId, Omit<HelperState, 'talk'>>()
  const stateOf = (id: HelperId) => states.get(id) ?? { wakes: [] }
  const of = (host: string) => kept.get(host) ?? []
  const project = (host: string, id: ProjectId) => cx.H(host).projects.some((p) => p.id === id)
  // a removed project is left out, as in hostd
  const read = (host: string, x: Helper): Helper =>
    x.projects ? { ...x, projects: x.projects.filter((id) => project(host, id)) } : x
  const must = (host: string, id: HelperId) => {
    const x = of(host).find((y) => y.id === id)
    if (!x) throw new HostError('absent', `no bot ${id} on this host`)
    return read(host, x)
  }
  const changed = (host: string) => cx.emit({ type: 'bots', host })
  const setState = (host: string, id: HelperId, x: Omit<HelperState, 'talk'>) => (states.set(id, x), changed(host))
  const talkOf = (host: string, id: HelperId) =>
    cx.H(host).sessions.find((s) => s.talk && s.helper === id && !s.archivedAt)
  const put = (host: string, x: Helper) => {
    fitHelper(x, of(host), (id) => project(host, id))
    const helper = { ...x, name: x.name.trim(), prompt: x.prompt.trim() }
    kept.set(host, [...of(host).filter((y) => y.id !== x.id), helper])
    const s = talkOf(host, x.id)
    if (s) {
      s.title = helper.name
      for (const k of ['model', 'effort', 'fast'] as const) delete s[k]
      const { agent, permission, model, effort, fast } = helper
      Object.assign(s, { agent, permission, ...(model && { model }), ...(effort && { effort }), ...(fast && { fast }) })
      rowOf(host, s)
    }
    return helper
  }
  const rowOf = (host: string, s: Session) => cx.emit({ type: 'hosts', host, change: { session: s } })
  function talk(host: string, id: HelperId, anew = false): Session {
    const x = must(host, id),
      was = talkOf(host, id)
    if (was && !anew) return was
    if (was) cx.call(host, 'session.archive', { session: was.id })
    const h = cx.H(host),
      path = `${h.home}/.duckdock/auto/${id}`
    let p = h.projects.find((y) => y.path === path)
    if (!p) h.projects.push((p = { ...folder(rid(), path, false), auto: true }))
    let w = h.workspaces.find((y) => y.projectId === p.id)
    if (!w) h.workspaces.push((w = workspace(rid(), p, null)))
    const s: Session = {
      ...session(rid(), x.agent, 'idle', x.name, w),
      ...{ agentSessionId: null, helper: id, talk: true as const, permission: x.permission },
      ...(x.model && { model: x.model }),
    }
    h.sessions.push(s)
    cx.emit({ type: 'hosts', host })
    changed(host)
    return s
  }
  // A task of the bot in a workspace: a subchat of its conversation, whose words stay in it.
  function bear(host: string, t: Session, x: Helper, at: Session['workspace'], title: string, readOnly?: true) {
    const s: Session = {
      ...session(rid(), x.agent, 'idle', titleOf(title), at),
      ...{ helper: x.id, parent: t.id, permission: x.permission },
      ...(readOnly && { readOnly }),
    }
    cx.H(host).sessions.push(s)
    rowOf(host, s)
    mods().push(host, t.id, { type: 'message_sent', id: rid(), to: s.id, toTitle: s.title, text: title })
    return s
  }
  const turnOf = (n: number, steps: Step[]): Step[] => [
    [0, { type: 'status', status: 'working' }],
    [0, { type: 'turn_start', turn: n }],
    ...steps,
    [200, { type: 'turn_end', turn: n }],
    [0, { type: 'status', status: 'idle' }],
  ]
  const later = (ms: number, run: () => void) => setTimeout(run, ms / mockLimits.speed)

  const handlers: HelperHandlers = {
    'helper.list': (host) => ({
      bots: {},
      kits: seed.some((s) => s.host === host) ? KITS : [],
      today: Object.fromEntries(seed.flatMap((s) => (s.host === host ? [[s.x.id, s.today]] : []))),
      helpers: of(host)
        .map((x) => read(host, x))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
      state: Object.fromEntries(
        of(host).map(({ id }) => {
          const at = talkOf(host, id)?.id
          return [id, { ...stateOf(id), ...(at && { talk: at }) }]
        }),
      ),
    }),
    'helper.put': (host, { helper: x, wakes }) => {
      const old = of(host).find((y) => y.id === x.id),
        helper = put(host, x),
        { ask, ...was } = stateOf(x.id)
      setState(host, x.id, {
        ...{ ...was, ...(wakes && { wakes }) },
        ...(ask && { ask: { ...ask, helper: keepPick(ask.helper, old, helper) } }),
      })
      return { helper }
    },
    'helper.remove': (host, { id }) => {
      must(host, id)
      kept.set(
        host,
        of(host).filter((x) => x.id !== id),
      )
      changed(host)
      return {}
    },
    'helper.new': (host, { helper, ready }) => {
      if (of(host).some((x) => x.id === helper.id)) throw new HostError('refused', 'this bot is here already')
      put(host, helper)
      states.set(helper.id, {
        ...{ draft: true, wakes: [] },
        ...(ready && { ask: { at: Date.now(), helper, wakes: [] } }),
      })
      return talk(host, helper.id)
    },
    'helper.talk': (host, { id, anew }) => talk(host, id, anew),
    'helper.decide': (host, { id, at, helper }) => {
      must(host, id)
      const { ask, draft, ...was } = stateOf(id)
      if (!ask || ask.at !== at) throw new HostError('stale', 'the bot asks for something else now')
      if (helper) put(host, helper)
      setState(host, id, helper ? { ...was, wakes: ask.wakes } : { ...was, ...(draft && { draft }) })
      cx.emit({ type: 'hosts', host })
      return {}
    },
    'helper.quiet': (host, { id, quiet }) => {
      must(host, id)
      const { quiet: _, ...x } = stateOf(id)
      setState(host, id, { ...x, ...(quiet && { quiet: true as const }) })
      return {}
    },
    'helper.call': (host, { id, session: to, text }) => {
      const x = must(host, id),
        { s: at } = mods().find(host, to)
      if (!callsBots(at)) throw new HostError('refused', 'a bot is called in a chat of yours')
      if (stateOf(id).draft || !worksIn(x, at.workspace.projectId))
        throw new HostError('refused', `${x.name} does not work in this project`)
      const call = rid(),
        by = { id: call, helper: id, name: x.name }
      mods().push(host, at.id, { type: 'bot_call', ...by, text })
      const task = bear(host, talk(host, id), x, at.workspace, at.title, true),
        answer = 'I read the chat. The change is right. One sentence of the README is out of date.'
      mods().play(host, task.id, turnOf(1, [[800, { type: 'assistant_text', text: answer }]]))
      later(1200, () => mods().push(host, at.id, { type: 'bot_said', ...by, text: answer, task: task.id }))
      return { id: call }
    },
    'helper.agent_ask': () => {
      throw new HostError('refused', "only a bot's chat has this tool")
    },
    'helper.agent_task': () => {
      throw new HostError('refused', "only a bot's chat has this tool")
    },
  }
  return {
    handlers,
    // A message in a bot's conversation. A draft's bot asks to start with what the human wrote; "task <what>" starts one.
    talkTurn(host: string, s: Session, text: string, images?: ImageRef[], files?: FileRef[]): Step[] {
      const x = must(host, s.helper!),
        was = stateOf(x.id),
        n = s.lastSeq + 1
      const say = (words: string): Step[] => [
        [0, { type: 'user', text, ...(images?.length && { images }), ...(files?.length && { files }) }],
        ...turnOf(n, [[600, { type: 'assistant_text', text: words }]]),
      ]
      if (was.draft) {
        later(700, () =>
          setState(host, x.id, {
            ...was,
            ask: {
              at: Date.now(),
              helper: { ...x, name: titleOf(text) || x.name, prompt: text, maxUsd: 5 },
              wakes: [{ id: asAutomationId(crypto.randomUUID()), text: PROMPT, on: FRIDAY }],
            },
          }),
        )
        return say('I can do that. Look at what I may do, and start me.')
      }
      const title = /^task (.+)$/.exec(text)?.[1],
        at = cx.H(host).workspaces.find((w) => worksIn(x, w.projectId) && !w.archivedAt)
      if (title && at) {
        const task = bear(host, s, x, at, title)
        mods().play(host, task.id, turnOf(1, [[1500, { type: 'assistant_text', text: 'Done.' }]]))
        return say('I started it.')
      }
      return say('Understood.')
    },
    // The running app's Editor has talked before, and one of its tasks waits for the human.
    seedTalk() {
      const host = 'local',
        x = of(host).find((y) => y.id === EDITOR)!
      states.set(EDITOR, {
        wakes: [{ id: asAutomationId('5e1f0000-0000-4000-8000-0000000000a1'), text: PROMPT, on: FRIDAY }],
      })
      const t = talk(host, EDITOR),
        at = cx.H(host).workspaces.find((w) => w.id === 'e441')!
      const push = (id: string, steps: Step[]) => steps.forEach(([, e]) => mods().push(host, id, e))
      push(t.id, [
        [0, { type: 'user', text: PROMPT, automation: true }],
        ...turnOf(1, [
          [0, { type: 'thinking', text: 'What landed since the last notes? The history of main says it.' }],
          [
            0,
            {
              type: 'tool_call',
              id: 'bs1',
              name: 'Bash',
              input: { command: 'gh pr list --state merged --search "merged:>2026-12-22"' },
              kind: 'shell',
            },
          ],
          [
            0,
            {
              type: 'tool_result',
              id: 'bs1',
              output: '#214 Card payments\n#212 Search by photo\n#209 Faster start',
              isError: false,
            },
          ],
          [0, { type: 'tool_call', id: 'bs2', name: 'mcp__duckdock__chat_find', input: { q: 'notes' }, kind: 'tool' }],
          [0, { type: 'tool_result', id: 'bs2', output: 'Notes 0.14', isError: false }],
          [0, { type: 'assistant_text', text: 'Six tasks reached the main branch this week. I start the notes.' }],
        ]),
      ])
      const done = bear(host, t, x, at, 'Notes 0.15'),
        waits = bear(host, t, x, at, 'Check the links on the site')
      push(done.id, turnOf(1, [[0, { type: 'assistant_text', text: 'The notes are ready: six sentences.' }]]))
      push(waits.id, [
        ...turnOf(1, [
          [
            0,
            {
              type: 'question',
              id: 'bq1',
              questions: [
                {
                  text: 'Two links lead to pages that are gone. What do I do with them?',
                  options: [{ label: 'Remove both' }, { label: 'Point them to the new pages' }],
                },
              ],
            },
          ],
          [0, { type: 'status', status: 'needs-approval' }],
        ]).slice(0, -2),
      ])
      push(t.id, [
        [0, { type: 'user', text: 'Leave out the changes of tests.' }],
        ...turnOf(2, [
          [
            0,
            {
              type: 'tool_call',
              id: 'bs3',
              name: 'mcp__duckdock__memory_save',
              input: { text: 'Leave out the changes of tests' },
              kind: 'tool',
            },
          ],
          [0, { type: 'tool_result', id: 'bs3', output: 'Saved as note #8.', isError: false }],
          [0, { type: 'assistant_text', text: 'Good. I keep that in mind for the next notes too.' }],
        ]),
      ])
    },
    // The one that a new chat in the project names.
    helperAt(host: string, id: HelperId, at: ProjectId): Helper {
      const x = of(host).find((y) => y.id === id)
      if (!x || !worksIn(read(host, x), at)) throw new HostError('absent', 'this bot does not work here')
      return x
    },
  }
}
