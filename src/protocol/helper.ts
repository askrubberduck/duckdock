// The helpers of a host (hostd/helpers.ts). Free of zod and node imports: the app bundles it.
export type { HelperId } from '../params-base-schema.ts'
export type { Helper } from '../params-helper-schema.ts'

// A helper that a kit on this host offers (its helpers/<file>.md). It works nowhere till the human enables it: a helper
// with from is then made. sha: of the prompt; it differs from from's once the kit changed it. title: the kit's.
export interface KitHelper {
  kit: string
  title?: string
  file: string
  name: string
  prompt: string
  sha: string
}
export const MAX_HELPERS = 50 // on a host
export const HELPER_CHARS = 20_000 // an instruction's
