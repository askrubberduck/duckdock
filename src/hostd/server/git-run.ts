// hostd's handler of git_run (server/server.ts): git, gh and glab for an agent whose commands run in a sandbox. The
// repository, its history and the logins stay out of there, so these commands run here, with no shell (hostd/git-line.ts).
// The files are a stranger's, maybe: no hook of the repository runs, and a program that its config names runs only after
// the human's yes (hostd/git-config.ts).
import { planning } from '../../agents.ts'
import { ttlCache } from '../../lib/cache.ts'
import { capRedacted } from '../../lib/redact.ts'
import { decide, denial } from '../../lib/rules.ts'
import { Duration } from '../../lib/time.ts'
import { runFile } from '../../node/proc.ts'
import { HostError, type Session, type Workspace } from '../../protocol.ts'
import type { PermissionRule } from '../../schema/settings.ts'
import { turns } from '../box/in-turn.ts'
import { programsOf } from '../git-config.ts'
import { apiWrites, gitLine } from '../git-line.ts'
import { outsideWord } from '../sandbox-files.ts'
import type { Handlers } from './requests.ts'

const TEXT_MAX = 40_000 // characters of one answer: about 10k tokens
const RUN_MS = 5 * Duration.Minute
const inTurn = turns<string>() // an agent makes many calls at once: git's index takes one at a time
// The programs of a repository that the human let run, by chat: a chat asks about each one time, and in turn.
const asking = turns<string>()
let calls = 0 // an order of the calls and the refusals: two may share a millisecond
const refused = ttlCache<{ at: number; why: string }>(Duration.Hour, 1000) // the last no, by chat and repository
const allowed = ttlCache<true>(Duration.Day, 1000)
const CONFIG = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['protocol.ext.allow', 'never'], // its address is a command
  ['protocol.file.allow', 'never'], // a repository in a folder runs its own hooks, as git gives it no config of ours
  ['rebase.instructionFormat', '%s'], // a line of it may be a command
  // into no submodule: a commit may name one that programsOf does not find in the index
  ['submodule.recurse', 'false'],
  ['rebase.autoStash', 'false'], // it reads the changes again after the checkout
  ['merge.autoStash', 'false'],
  ['push.recurseSubmodules', 'no'],
  ['diff.submodule', 'short'],
] as const

// No editor, pager, browser or question: nobody is there to answer.
function quiet(env: Record<string, string | undefined>) {
  const n = Number(env.GIT_CONFIG_COUNT) || 0
  return {
    ...env,
    ...{ GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', EDITOR: 'true', VISUAL: 'true', BROWSER: 'true' },
    ...{ GIT_PAGER: 'cat', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true' },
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
        const rules = o.rules(s),
          v = decide(rules, 'mcp__duckdock__git_run', { command })
        if (v?.decision === 'deny') no(denial(v.rule))
        // a rule that holds gh pr merge back cannot see the same merge by its address
        const held = rules.some((r) => r.decision !== 'allow' && r.prefix?.[0]?.includes(line.argv[0]!))
        return { s, line, asks: v?.decision === 'ask' || (held && apiWrites(line.argv)) }
      }
      let { s, line, asks } = look()
      if (asks) {
        const why = await o.ask(s, { command: o.clean(s, command), ...(dir && { dir }) })
        if (why) no(why)
      }
      const parts = o.parts(s),
        at = `${dir?.replace(/^\.\/|\/+$/g, '')}/`
      const part = parts.length === 1 ? parts[0] : parts.find((x) => x.at === at || `${x.w.dir}/` === at)
      if (!part) return no(`dir must be a repository of this task: ${parts.map((x) => x.at.slice(0, -1)).join(', ')}`)
      const file = outsideWord(s.workspace.dir, part.w.dir, line.argv)
      if (file)
        no(
          `git_run: ${o.clean(s, file)} may name a file outside the chat's folder. Copy what you need into that folder`,
        )
      const env = quiet({ ...process.env, ...o.env(s) })
      const came = ++calls,
        repo = `${s.id}\n${part.w.dir}`
      await asking(repo, async () => {
        for (;;) {
          ;({ s, line } = look()) // the human's answer, or another call's, may have taken long
          const key = (x: string) => `${repo}\n${x}`
          const ask = (await programsOf(part.w.dir, env, line.argv)).filter((x) => !allowed.get(key(x)))
          if (!ask.length) return
          const last = refused.get(repo)
          if (last && last.at > came) no(last.why) // it waited beside the one that was refused
          const names = o.clean(s, ask.join('\n')),
            reason = `The files of this repository make git run these programs on your host, outside the sandbox:\n${names}`
          const why = await o.ask(s, { command: o.clean(s, command), ...(dir && { dir }), reason })
          if (why) {
            refused.set(repo, { at: ++calls, why: `${why}\n${reason}` })
            no(`${why}\n${reason}`)
          }
          for (const x of ask) allowed.set(key(x), true)
        } // and the config again: it may have changed meanwhile
      })
      const isGit = line.argv[0] === 'git'
      const run = () =>
        runFile(['sh', '-c', 'exec "$@" 2>&1', 'sh', ...line.argv], {
          cwd: part.w.dir,
          env,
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
