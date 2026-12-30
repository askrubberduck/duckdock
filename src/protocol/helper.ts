// The helpers of a host (hostd/bots/helpers.ts). Free of zod and node imports: the app bundles it.
import type { Helper, Wake } from '../schema/params/helper.ts'
import type { ProjectId, SessionId } from '../schema/params/params.ts'
import { HostError } from './rpc/rpc.ts'

export type { HelperId } from '../schema/params/base.ts'
export type { Helper, Wake } from '../schema/params/helper.ts'

// Beside a bot's own row. talk: its one conversation with the human, a chat in a folder of its own; none till the first
// word. off: the human paused it, so it starts nothing by itself. quiet: it writes nothing to the messenger by itself.
// every: the minutes between its own looks at what goes on. next: when it looks next; absent: it looks at nothing. ask:
// the change that its agent asks for, which the human alone makes (helper.decide).
export type HelperState = {
  talk?: SessionId
  off?: true
  quiet?: true
  every: number
  next?: number
  ask?: HelperAsk
  wakes: Wake[]
}
export type HelperAsk = { at: number; helper: Helper }
export const LOOK_MINUTES = { least: 15, usual: 60, most: 1440 }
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
    throw new HostError('refused', `there is a bot named ${name} already`)
  if (others.length >= MAX_HELPERS) throw new HostError('refused', `a host has at most ${MAX_HELPERS} bots`)
}
