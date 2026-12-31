// hostd's handler of git_run (server/server.ts): git, gh and glab for an agent whose commands run in a sandbox. The
// repository, its history and the logins stay out of there, so these commands run here, with no shell (hostd/git-line.ts).
// The files are a stranger's, maybe: no hook of the repository runs.
import { planning } from '../../agents.ts'
import { capRedacted } from '../../lib/redact.ts'
import { decide, denial } from '../../lib/rules.ts'
import { Duration } from '../../lib/time.ts'
import { runFile } from '../../node/proc.ts'
import { HostError, type Session, type Workspace } from '../../protocol.ts'
import type { PermissionRule } from '../../schema/settings.ts'
import { turns } from '../box/in-turn.ts'
import { gitLine } from '../git-line.ts'
import type { Handlers } from './requests.ts'

const TEXT_MAX = 40_000 // characters of one answer: about 10k tokens
const RUN_MS = 5 * Duration.Minute
const inTurn = turns<string>() // an agent makes many calls at once: git's index takes one at a time
const CONFIG = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['protocol.file.allow', 'never'], // a repository in a folder runs its own hooks, as git gives it no config of ours
] as const

// No editor, pager, browser or question: nobody is there to answer.
function quiet(env: Record<string, string | undefined>) {
  const n = Number(env.GIT_CONFIG_COUNT) || 0
  return {
    ...env,
    ...{ GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', EDITOR: 'true', VISUAL: 'true', BROWSER: 'true' },
    ...{ GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_PROMPT: '1', NO_COLOR: '1', PAGER: 'cat' },
    GIT_CONFIG_COUNT: String(n + CONFIG.length),
    ...Object.fromEntries(
      CONFIG.flatMap(([k, v], i) => [
        [`GIT_CONFIG_KEY_${n + i}`, k],
        [`GIT_CONFIG_VALUE_${n + i}`, v],
      ]),
    ),
  }
}

export const gitHandlers = (o: {
  caller: (token: string) => Session
  sandboxed: (s: Session) => boolean
  reads: (s: Session) => boolean // a chat that changes nothing
  rules: (s: Session) => PermissionRule[] // its project's command rules
  ask: (s: Session, input: unknown) => Promise<string | undefined> // the human's answer (sessions hostAsk)
  parts: (s: Session) => { w: Workspace; at: string }[] // its repositories; at: the folder of one in a task
  env: (s: Session) => Record<string, string>
  clean: (s: Session, x: string) => string // the secrets go out
}) =>
  ({
    'git.run': async ({ token, command, dir }) => {
      const no = (why: string): never => {
        throw new HostError('refused', why)
      }
      // hostd reads the rules in every permission mode: they are what a sandbox leaves of a shell here
      const look = () => {
        const s = o.caller(token)
        if (!o.sandboxed(s)) no("this chat's commands do not run in a sandbox: use your own shell for git")
        const line = gitLine(command)
        if (typeof line === 'string') return no(`git_run: ${line}`)
        if (!line.reads && (o.reads(s) || planning(s))) no('this chat only reads now: it changes no repository')
        const v = decide(o.rules(s), 'mcp__duckdock__git_run', { command })
        if (v?.decision === 'deny') no(denial(v.rule))
        return { s, line, asks: v?.decision === 'ask' }
      }
      let { s, line, asks } = look()
      if (asks) {
        const why = await o.ask(s, { command: o.clean(s, command), ...(dir && { dir }) })
        if (why) no(why)
        ;({ s, line } = look()) // the human's answer may have taken long
      }
      const parts = o.parts(s),
        at = `${dir?.replace(/^\.\/|\/+$/g, '')}/`
      const part = parts.length === 1 ? parts[0] : parts.find((x) => x.at === at || `${x.w.dir}/` === at)
      if (!part) return no(`dir must be a repository of this task: ${parts.map((x) => x.at.slice(0, -1)).join(', ')}`)
      const isGit = line.argv[0] === 'git'
      const run = () =>
        runFile(['sh', '-c', 'exec "$@" 2>&1', 'sh', ...line.argv], {
          cwd: part.w.dir,
          env: quiet({ ...process.env, ...o.env(s) }),
          timeoutMs: RUN_MS,
        })
      const r = await (isGit ? inTurn(part.w.dir, run) : run())
      const head = line.reads && isGit
      return {
        code: r.code,
        output: capRedacted(r.stdout.trimEnd(), (x) => o.clean(s, x), TEXT_MAX, head ? 'head' : 'tail', '\n…\n'),
      }
    },
  }) satisfies Partial<Handlers>
