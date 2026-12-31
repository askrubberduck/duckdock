// The helpers of a host (hostd/bots/helpers.ts). Free of zod and node imports: the app bundles it.
import type { Helper, Wake } from '../schema/params/helper.ts'
import type { ProjectId, SessionId } from '../schema/params/params.ts'
import type { MergesAlone } from './factory/size.ts'
import { HostError } from './rpc/rpc.ts'

export type { HelperId } from '../schema/params/base.ts'
export type { Helper, Wake } from '../schema/params/helper.ts'

// How a bot works. every: the minutes between its own looks at what goes on. on: what makes it look at once. may: the
// rights over the human's chats that hostd holds it to; none: it may not. asks: what it leaves to the human, in words
// that go after "about".
export type HelperRules = {
  every: number
  wakes: Wake[]
  on?: HelperEvent[]
  may?: HelperMay[]
  asks?: string[]
}
export const HELPER_EVENTS = ['chat-waits', 'chat-failed', 'chat-done'] as const
export type HelperEvent = (typeof HELPER_EVENTS)[number]
// answer: the questions of the human's chats. build: small and usual tasks go on the factory without the human's go.
// merge-…: such a task merges without them, up to that size, where the project's rule lets it (factory/size.ts).
export const HELPER_MAY = ['answer', 'build', 'merge-small', 'merge-usual'] as const
export type HelperMay = (typeof HELPER_MAY)[number]
export const mergesOf = (may: readonly HelperMay[] | undefined): MergesAlone =>
  may?.includes('merge-usual') ? 'usual' : may?.includes('merge-small') ? 'small' : 'none'
// After so many small merges in a row that the human took as they were, a bot asks to merge such ones itself.
export const MERGES_TO_ASK = 8
// Beside a bot's own row. talk: its one conversation with the human, a chat in a folder of its own; none till the first
// word. off: the human paused it, so it starts nothing by itself. quiet: it writes nothing to the messenger by itself.
// next: when it looks next; absent: it looks at nothing. ask: what its agent asks for, which the human alone gives
// (helper.decide).
export type HelperState = HelperRules & {
  talk?: SessionId
  off?: true
  quiet?: true
  next?: number
  ask?: HelperAsk
}
// first: a new bot tells how it understood its job, and begins on the human's yes. needs: a service that it lacks.
export type HelperAsk = {
  at: number
  helper: Helper
  rules?: Partial<HelperRules>
  first?: true
  needs?: HelperNeed
  merged?: number // hostd asks for it: may it merge small changes itself, after so many that the human took
}
export type HelperNeed = { name: string; why: string }
// What a bot did by itself, for its journal. say: a word to a chat; wake: one to a chat that had failed.
export type HelperDeed = {
  id: number
  ts: number
  kind: 'task' | 'say' | 'wake' | 'answer' | 'build' | 'retry' | 'merge'
  chat?: SessionId // none: a task of the factory
  title: string
  text: string
}
// What a new bot could take on, by what went on here in the last week: chats that waited for the human for over two
// hours, open pull requests with failed checks, new issues.
export type HelperOffer = { kind: 'chats'; n: number } | { kind: 'checks' | 'issues'; n: number; project: string }
// A bot answers a chat only when it is at least so sure.
export const SURE = 0.7
export const LOOK_MINUTES = { least: 15, usual: 60, most: 1440 }
// A reminder that a bot sets for itself (bot_watch): after so many minutes, and so many of a bot at most.
export const WATCH_MINUTES = { least: 5, most: 10080 }
export const MAX_WATCHES = 20
// The dollars a day of a new bot. Also the most that one without a limit may have spent when it starts by itself.
export const OWN_USD = 5

// A helper that a kit on this host offers (its bots/<file>.md). It works nowhere till the human enables it: a helper
// with from is then made, and begins by itself. sha: of the prompt; it differs from from's once the kit changed it. title: the kit's.
export interface KitHelper {
  kit: string
  title?: string
  file: string
  name: string
  prompt: string
  sha: string
}
const MAX_HELPERS = 50 // on a host
export const MAX_WAKES = 20 // of a bot
export const MAX_TASKS = 5 // of a bot at work at once
export const HELPER_CHARS = 20_000 // an instruction's
// The bot of an ask that waits, after the human changed the bot from was to now: an ask never changes the model, and
// rights that it did not ask to change stay the human's.
export const keepPick = (asked: Helper, was: Helper | null | undefined, now: Helper): Helper => {
  const { model: _, effort: _e, fast: _f, kinds, ...rest } = asked,
    { agent, model, effort, fast } = now
  return {
    ...{ ...rest, agent, permission: asked.permission === was?.permission ? now.permission : asked.permission },
    ...(model && { model }),
    ...(effort && { effort }),
    ...(fast && { fast }),
    ...kindsFor({ agent, kinds }),
  }
}
// The kinds of question that a bot advises the foreman on: hostd takes them of a Claude bot alone.
export const kindsFor = ({ agent, kinds }: Pick<Helper, 'agent' | 'kinds'>) =>
  agent === 'claude' && kinds?.length ? { kinds } : {}
// The instruction of a bot that has no job yet: a row has some. Its agent writes the first one by the human's words.
export const NO_JOB = '-'
export const hasJob = (x: Pick<Helper, 'prompt'>) => x.prompt !== NO_JOB
// How the message of its own look begins (hostd/bots/look.ts).
export const LOOKED = 'You looked around by yourself.'
// A bot's answer to news that needs no words: the clients and the messengers show nothing.
export const SILENT = 'NOTHING_TO_SAY'
export const isSilent = (text: string) => text.trim() === SILENT
// The rights of a bot's conversation and of its tasks: they read words of others and have the human's services, so they
// never work without a question.
export const askingPermission = (p: Helper['permission']): Helper['permission'] => (p === 'bypass' ? 'auto' : p)
// None named: every project.
export const worksIn = (x: Pick<Helper, 'projects'>, project: ProjectId) => x.projects?.includes(project) ?? true
// Throws unless the host may keep x beside the others in all. here: the host has the project.
export function fitHelper(x: Helper, all: readonly Helper[], here: (id: ProjectId) => boolean) {
  const gone = x.projects?.find((id) => !here(id)),
    name = x.name.trim(),
    others = all.filter((y) => y.id !== x.id)
  if (gone) throw new HostError('absent', `no project ${gone} on this host`)
  // a chat and a card name it: two of one name would hide who spoke
  if (others.some((y) => y.name.toLowerCase() === name.toLowerCase()))
    throw new HostError('refused', `there is a helper named ${name} already`)
  if (others.length >= MAX_HELPERS) throw new HostError('refused', `a host has at most ${MAX_HELPERS} helpers`)
}
