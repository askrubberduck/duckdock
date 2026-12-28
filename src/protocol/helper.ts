// The helpers of a host (hostd/helpers.ts). Free of zod and node imports: the app bundles it.
import type { Helper } from '../params-helper-schema.ts'
import type { ProjectId } from '../params-schema.ts'
import { HostError } from './rpc.ts'

export type { HelperId } from '../params-base-schema.ts'
export type { Helper } from '../params-helper-schema.ts'

// A helper that a kit on this host offers (its bots/<file>.md). It works nowhere till the human enables it: a helper
// with from is then made. sha: of the prompt; it differs from from's once the kit changed it. title: the kit's.
export interface KitHelper {
  kit: string
  title?: string
  file: string
  name: string
  prompt: string
  sha: string
}
const MAX_HELPERS = 50 // on a host
export const HELPER_CHARS = 20_000 // an instruction's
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
