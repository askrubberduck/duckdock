// The mock's helpers on each host, by hostd's rules (hostd/bots/helpers.ts, hostd/bots/chats.ts).
import { Duration } from '../../lib/time.ts'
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
  hasJob,
  keepPick,
  LOOK_MINUTES,
  LOOKED,
  SILENT,
  askingPermission,
  worksIn,
} from '../../protocol.ts'
import { asAutomationId, asHelperId, asProjectId } from '../../protocol/ids.ts'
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
const BEGUN = 'I looked around. Two chats wait for an answer. I take the first one now.'
const PROMPT = 'Every Friday tell me what changed in the project.'
export function createHelpers(cx: Deps, mods: () => Ctx, seed: readonly HelperSeed[] = []) {
  const born = Date.now()
  const kept = new Map<string, Helper[]>()
  for (const { host, x } of seed) kept.set(host, [...(kept.get(host) ?? []), x])
  const states = new Map<HelperId, Omit<HelperState, 'talk'>>()
  const stateOf = (id: HelperId): Omit<HelperState, 'talk'> =>
    states.get(id) ?? { every: LOOK_MINUTES.usual, wakes: [] }
  const of = (host: string) => kept.get(host) ?? []
  const project = (host: string, id: ProjectId) => cx.H(host).projects.some((p) => p.id === id)
  // a removed project is left out, as in hostd
  const read = (host: string, x: Helper): Helper =>
    x.projects ? { ...x, projects: x.projects.filter((id) => project(host, id)) } : x
  const must = (host: string, id: HelperId) => {
    const x = of(host).find((y) => y.id === id)
    if (!x) throw new HostError('absent', `no helper ${id} on this host`)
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
      const { agent, model, effort, fast } = helper,
        permission = askingPermission(helper.permission)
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
      ...{ agentSessionId: null, helper: id, talk: true as const, permission: askingPermission(x.permission) },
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
      ...{ helper: x.id, parent: t.id, permission: askingPermission(x.permission) },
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
  const noAgents = () => {
    throw new HostError('refused', "only a helper's chat has this tool")
  }
  const later = (ms: number, run: () => void) => setTimeout(run, ms / mockLimits.speed)

  const handlers: HelperHandlers = {
    'helper.list': (host) => ({
      bots: {},
      kits: seed.some((s) => s.host === host) ? KITS : [],
      unpriced: [],
      today: Object.fromEntries(seed.flatMap((s) => (s.host === host ? [[s.x.id, s.today]] : []))),
      helpers: of(host)
        .map((x) => read(host, x))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
      state: Object.fromEntries(
        of(host).map((x) => {
          const at = talkOf(host, x.id)?.id,
            s = stateOf(x.id)
          const next = !s.off && hasJob(x) && { next: born + s.every * Duration.Minute }
          return [x.id, { ...s, ...(at && { talk: at }), ...next }]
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
    'helper.new': (host, { helper }) => {
      if (of(host).some((x) => x.id === helper.id)) throw new HostError('refused', 'this helper is here already')
      put(host, helper)
      return talk(host, helper.id)
    },
    'helper.talk': (host, { id, anew }) => talk(host, id, anew),
    'helper.decide': (host, { id, at, helper }) => {
      must(host, id)
      const { ask, ...was } = stateOf(id)
      if (!ask || ask.at !== at) throw new HostError('stale', 'the helper asks for something else now')
      if (helper && !ask.merged) put(host, helper)
      setState(host, id, helper ? { ...was, ...ask.rules } : was)
      cx.emit({ type: 'hosts', host })
      const s = helper && ask.first && talkOf(host, id)
      if (s) mods().play(host, s.id, turnOf(s.lastSeq + 1, [[600, { type: 'assistant_text', text: BEGUN }]]))
      return {}
    },
    'helper.set': (host, { id, off, quiet, every }) => {
      must(host, id)
      const { off: wasOff, quiet: wasQuiet, ...x } = stateOf(id)
      setState(host, id, {
        ...{ ...x, every: every ?? x.every },
        ...((off ?? wasOff) && { off: true as const }),
        ...((quiet ?? wasQuiet) && { quiet: true as const }),
      })
      return {}
    },
    'helper.call': (host, { id, session: to, text }) => {
      const x = must(host, id),
        { s: at } = mods().find(host, to)
      if (!callsBots(at)) throw new HostError('refused', 'a helper is called in a chat of yours')
      if (!hasJob(x) || !worksIn(x, at.workspace.projectId))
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
    'helper.did': (host, { id }) => {
      must(host, id)
      const [a, b] = cx.H(host).sessions.filter((s) => s.kind === 'chat' && !s.helper && !s.parent)
      if (id !== EDITOR || !a || !b) return { deeds: [] }
      const at = (n: number, minutes: number) => ({ id: n, ts: born - minutes * Duration.Minute })
      return {
        deeds: [
          { ...at(4, 6), kind: 'merge', title: 'ENG-171 A dead link in the footer', text: '' },
          { ...at(3, 12), kind: 'answer', chat: a.id, title: a.title, text: 'Which currency first? EUR (the ticket)' },
          { ...at(2, 58), kind: 'build', title: 'ENG-171 A dead link in the footer', text: '' },
          { ...at(1, 95), kind: 'wake', chat: b.id, title: b.title, text: 'The network is back. Go on.' },
        ],
      }
    },
    'helper.offers': (host) => ({
      offers: seed.some((s) => s.host === host)
        ? [
            { kind: 'chats', n: 3 },
            { kind: 'checks', n: 4, project: 'shop' },
            { kind: 'issues', n: 6, project: 'site' },
          ]
        : [],
    }),
    'helper.agent_ask': noAgents,
    'helper.agent_build': noAgents,
    'helper.agent_retry': noAgents,
    'helper.agent_answer': noAgents,
    'helper.agent_look': noAgents,
    'helper.agent_watch': noAgents,
    'helper.agent_say': noAgents,
    'helper.agent_task': noAgents,
  }
  return {
    handlers,
    // A message in a bot's conversation. One without a job tells how it understood the human, and begins on their yes; "more" asks for
    // more rights; "task <what>" starts one.
    talkTurn(host: string, s: Session, text: string, images?: ImageRef[], files?: FileRef[]): Step[] {
      const x = must(host, s.helper!),
        was = stateOf(x.id),
        n = s.lastSeq + 1
      const say = (words: string): Step[] => [
        [0, { type: 'user', text, ...(images?.length && { images }), ...(files?.length && { files }) }],
        ...turnOf(n, [[600, { type: 'assistant_text', text: words }]]),
      ]
      if (!hasJob(x)) {
        const helper = { ...x, name: titleOf(text) || x.name, prompt: text },
          rules = {
            may: ['answer' as const, 'build' as const],
            on: ['chat-waits' as const, 'chat-failed' as const],
            asks: ['money'],
          }
        later(700, () => setState(host, x.id, { ...was, ask: { at: Date.now(), helper, rules, first: true } }))
        return say('This is how I understood it.')
      }
      if (text === 'more') {
        const helper: Helper = { ...x, permission: 'bypass', maxUsd: 20 }
        later(700, () => setState(host, x.id, { ...was, ask: { at: Date.now(), helper } }))
        return say('I need more for that. Say yes on the card.')
      }
      if (text === 'merge') {
        const rules = { may: [...(was.may ?? []), 'merge-small' as const] }
        later(700, () => setState(host, x.id, { ...was, ask: { at: Date.now(), helper: x, merged: 8, rules } }))
        return say('My eighth small change is in the main branch.')
      }
      if (text === 'sentry') {
        const needs = { name: 'Sentry', why: 'I do not see why the cart fails for buyers. Sentry has these errors.' }
        later(700, () => setState(host, x.id, { ...was, ask: { at: Date.now(), helper: x, needs } }))
        return say('I miss one service for that.')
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
        every: LOOK_MINUTES.usual,
        may: ['answer', 'build'],
        on: ['chat-waits', 'chat-failed'],
        asks: ['money'],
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
        [0, { type: 'user', text: `${LOOKED} Nothing new.`, automation: true }],
        ...turnOf(3, [[0, { type: 'assistant_text', text: SILENT }]]),
        [0, { type: 'user', text: `${LOOKED} A task landed.`, automation: true }],
        ...turnOf(4, [
          [
            0,
            {
              type: 'assistant_text',
              text: '#216 landed: a refund in one tap. It belongs at the top of the notes, above the photo search. I put it there.',
            },
          ],
        ]),
      ])
    },
    // The one that a new chat in the project names.
    helperAt(host: string, id: HelperId, at: ProjectId): Helper {
      const x = of(host).find((y) => y.id === id)
      if (!x || !worksIn(read(host, x), at)) throw new HostError('absent', 'this helper does not work here')
      return x
    },
  }
}
