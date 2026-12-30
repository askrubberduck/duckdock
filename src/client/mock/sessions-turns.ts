// The scripted turns of the mock's chats, and the answers they get to a command's ask (hostd's sessions/turns.ts).

import { isAgent } from '../../agents.ts'
import { decide, ruleText } from '../../lib/rules.ts'
import { permissionsOf, CODEX_PLAN, REVIEW_STOP, reviewVerdict, stopOf } from '../../protocol.ts'
import type { AskReview, FileRef, ImageRef, Risk, Session } from '../../protocol.ts'
import type { Deps } from './index.ts'
import { MODELS, PATCH_TURN, stat, todoList, type Step } from './seed.ts'
import type { Core } from './sessions-core.ts'

export function createTurns(cx: Deps, c: Core) {
  const { H, emit } = cx
  const { log, turns, reviews, runAsks, row } = c
  const modelNow = (host: string, id: string) => {
    const s = H(host).sessions.find((x) => x.id === id)
    return s && (s.model ?? (isAgent(s.agent) ? MODELS[s.agent] : []).find((m) => m.isDefault)?.id)
  }
  // "write <path>": the turn writes that file (workspace.diff then lists it) and runs on a while after.
  const turn = (
    host: string,
    id: string,
    text: string,
    prompt = true,
    images?: ImageRef[],
    files?: FileRef[],
  ): Step[] => {
    const n = (turns.get(id) ?? 0) + 1
    turns.set(id, n)
    const wrote = /^write (\S+)$/.exec(text)?.[1]
    const s = H(host).sessions.find((s) => s.id === id)
    const codexPlan = s?.agent === 'codex' && s.plan
    const head: Step[] = [
      ...(prompt
        ? ([[0, { type: 'user', text, ...(images?.length && { images }), ...(files?.length && { files }) }]] as Step[])
        : []),
      [0, { type: 'status', status: 'working' }],
      [0, { type: 'turn_start', turn: n }],
      [400, { type: 'tool_call', id: `r${n}`, name: 'Read', input: { file_path: 'src/app.ts' } }],
      [
        300,
        { type: 'tool_result', id: `r${n}`, output: 'import { serve } from "bun";\n\nserve({ ... })', isError: false },
      ],
    ]
    if (text === 'usage limit' || text === 'usage limit unknown')
      return [
        ...head.slice(0, -2),
        [
          100,
          {
            type: 'usage_limit',
            message: 'Usage limit reached.',
            resetAt: text === 'usage limit' ? Date.now() + 45_000 : null,
          },
        ],
        [0, { type: 'turn_end', turn: n }],
        [0, { type: 'status', status: 'idle' }],
      ]
    if (text.startsWith('run ') && s) return [...head, ...runSteps(host, s, n, text.slice(4))]
    return [
      ...head,
      ...(text.startsWith('plan ') && (s?.agent === 'claude' || codexPlan)
        ? ([
            [
              300,
              {
                type: 'approval_request',
                id: `pl${n}`,
                tool: codexPlan ? CODEX_PLAN : 'ExitPlanMode',
                input: { plan: '## Plan\n\n1. **Wrap** fetch in src/app.ts' },
              },
            ],
            ...(codexPlan ? ([[0, { type: 'turn_end', turn: n }]] as Step[]) : []),
            [0, { type: 'status', status: 'needs-approval' }],
          ] as Step[])
        : text.startsWith('ask ')
          ? ([
              // "ask …": the agent's questions (one choice, several, a typed one)
              [
                300,
                {
                  type: 'question',
                  id: `q${n}`,
                  questions: [
                    {
                      header: 'Target',
                      text: 'Which build to clean?',
                      options: [{ label: 'debug' }, { label: 'release', description: 'the shipped one' }],
                    },
                    {
                      text: 'What runs after?',
                      options: [{ label: 'lint' }, { label: 'test' }, { label: 'bench' }],
                      multi: true,
                    },
                    { text: 'Output dir?', options: [{ label: 'dist' }, { label: 'build' }], custom: true },
                  ],
                },
              ],
              [0, { type: 'status', status: 'needs-approval' }],
              // "ask withdraw": the agent withdraws them (hostd's ask_closed), works on and ends its turn
              ...(text === 'ask withdraw'
                ? ([
                    [2000, { type: 'answered', id: `q${n}`, answers: null, by: 'agent' }],
                    [0, { type: 'status', status: 'working' }],
                    [600, { type: 'turn_end', turn: n }],
                    [0, { type: 'status', status: 'idle' }],
                  ] as Step[])
                : []),
            ] as Step[])
          : ([
              // "todos …": the agent's task list, one item done and the next in progress ("todos done": all done)
              ...(text.startsWith('todos ')
                ? ([
                    [300, { type: 'tool_call', id: `td${n}`, name: 'TodoWrite', input: { todos: [] } }],
                    [
                      0,
                      {
                        type: 'tool_result',
                        id: `td${n}`,
                        output: 'Todos have been modified successfully.',
                        isError: false,
                      },
                    ],
                    [0, todoList(0)],
                    [300, todoList(text === 'todos done' ? 3 : 1)],
                  ] as Step[])
                : []),
              // "line …": the chat as a factory line's builder asks the human (factory_ask; push puts its item on the line);
              // "line twice": then asks again, refused (one is open already); "line pick": with options
              ...(text.startsWith('line ')
                ? ([
                    [
                      300,
                      {
                        type: 'tool_call',
                        id: `fa${n}`,
                        name: 'mcp__duckdock__factory_ask',
                        input: {
                          question: 'Keep the v1 CSV columns?',
                          ...(text === 'line pick' && {
                            options: [
                              { label: 'Keep them', description: 'v1 readers go on' },
                              { label: 'Drop legacy_id' },
                            ],
                          }),
                        },
                      },
                    ],
                    [200, { type: 'tool_result', id: `fa${n}`, output: '{}', isError: false }],
                    ...(text === 'line twice'
                      ? [
                          [
                            200,
                            {
                              type: 'tool_call',
                              id: `fb${n}`,
                              name: 'mcp__duckdock__factory_ask',
                              input: { question: 'Or drop them?' },
                            },
                          ],
                          [
                            200,
                            {
                              type: 'tool_result',
                              id: `fb${n}`,
                              output: 'factory_ask: a question is open already: end your turn, its answer comes next',
                              isError: true,
                            },
                          ],
                        ]
                      : []),
                  ] as Step[])
                : []),
              ...(wrote
                ? ([
                    [
                      2500,
                      {
                        type: 'tool_call',
                        id: `mw${n}`,
                        name: 'Write',
                        input: { file_path: wrote, content: 'written\n' },
                        kind: 'edit',
                        locations: [{ path: wrote }],
                      },
                    ],
                    [
                      300,
                      {
                        type: 'tool_result',
                        id: `mw${n}`,
                        output: `File created successfully at: ${wrote}`,
                        isError: false,
                        diff: [
                          { path: wrote, write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+written'] }] },
                        ],
                      },
                    ],
                    [8000, { type: 'assistant_text', text: 'Still working.' }],
                  ] as Step[])
                : []),
              [400, { type: 'assistant_text', text: `echo: ${text}` }],
              [
                200,
                {
                  type: 'turn_end',
                  turn: n,
                  costUsd: 0.0123 * n,
                  diffstat: stat(PATCH_TURN),
                  model: modelNow(host, id),
                  native: { resume: s?.agentSessionId ?? id, at: `t${n}` }, // as an adapter marks it (fake.ts)
                },
              ],
              [0, { type: 'status', status: 'idle' }],
            ] as Step[])),
    ]
  }

  // "run <command>": the agent asks to run it (Bash), answered as hostd answers (hostd/sessions/turns.ts handle): bypass asks
  // nothing, the project's rules first, then an auto chat's reviewer, else the human. The mock's reviewer rates by the
  // command's words (rm critical, push high, else low), asked when the human's earlier messages name its first word.
  // Denied, the agent tries again, till the reviewer stops (REVIEW_STOP) and the ask goes to the human.
  const runSteps = (host: string, s: Session, n: number, command: string): Step[] => {
    const input = { command },
      done = (i: string, out: string): Step[] => [
        [300, { type: 'tool_call', id: i, name: 'Bash', input }],
        [300, { type: 'tool_result', id: i, output: out, isError: false }],
        [300, { type: 'assistant_text', text: `Ran ${command}.` }],
      ],
      end = (steps: Step[]): Step[] => [
        ...steps,
        [200, { type: 'turn_end', turn: n, costUsd: 0.01, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ]
    if (s.permission === 'bypass') return end(done(`b${n}`, ''))
    const ask = (i: string, review?: AskReview) =>
      [300, { type: 'approval_request', id: i, tool: 'Bash', input, ...(review && { review }) }] as Step
    const v = decide(
      Object.values(
        cx.call(host, 'settings.get', { project: s.workspace.projectId }).effective.permissions?.rules ?? {},
      ),
      'Bash',
      input,
    )
    if (v && v.decision !== 'ask') {
      const by: Step = [
        0,
        {
          type: 'approval_resolved',
          id: `x${n}`,
          decision: v.decision,
          by: 'rule',
          rule: ruleText(v.rule),
          ...(v.rule.why && { message: v.rule.why }),
        },
      ]
      return end([
        ask(`x${n}`),
        by,
        ...(v.decision === 'allow'
          ? done(`x${n}`, '')
          : ([
              [0, { type: 'tool_result', id: `x${n}`, output: 'denied by the rule', isError: true }],
              [300, { type: 'assistant_text', text: 'A rule denied it.' }],
            ] as Step[])),
      ])
    }
    const sv = cx.call(host, 'settings.get', {}),
      model = permissionsOf(sv.app, sv.host).reviewer
    const steps: Step[] = []
    let review: AskReview | undefined,
      r = reviews.get(s.id) ?? [] // as push will count them once they land
    // as hostd: the reviewer takes only what no rule matched, a rule's ask is the human's
    for (let k = 0; !v && s.permission === 'auto' && model && !s.autoStop && !stopOf(r); k++) {
      const risk: Risk = /\brm\b/.test(command) ? 'critical' : /\bpush\b/.test(command) ? 'high' : 'low'
      const word = risk === 'critical' ? 'rm' : risk === 'high' ? 'push' : command.split(/\s+/)[0]!
      const asked = (log.get(s.id) ?? []).some(
        (e) => e.type === 'user' && !e.text.startsWith('run ') && e.text.includes(word),
      )
      const why = `the mock's reviewer rates ${word} ${risk}`
      const d = reviewVerdict(risk, asked)
      if (d === 'ask') {
        review = { risk, why }
        break
      }
      r = r.concat(d === 'deny').slice(-REVIEW_STOP.last)
      steps.push(ask(`v${n}-${k}`), [
        0,
        { type: 'approval_resolved', id: `v${n}-${k}`, decision: d, by: 'reviewer', risk, message: why },
      ])
      if (d === 'allow') return end([...steps, ...done(`v${n}-${k}`, '')])
      steps.push(
        [0, { type: 'tool_result', id: `v${n}-${k}`, output: `denied by the reviewer: risk ${risk}`, isError: true }],
        [300, { type: 'assistant_text', text: 'The reviewer denied it. Trying again.' }],
      )
    }
    runAsks.add(`${s.id}/a${n}`)
    return [...steps, ask(`a${n}`, review), [0, { type: 'status', status: 'needs-approval' }]]
  }
  // hostd's reviewAgain: the human's own message or allow starts the reviewer again where it stopped.
  const reviewAgain = (host: string, s: Session) => {
    reviews.delete(s.id)
    if (s.autoStop) (delete s.autoStop, emit(row(host, s)))
  }
  return { turn, modelNow, reviewAgain }
}
export type Turns = ReturnType<typeof createTurns>
