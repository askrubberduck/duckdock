// The helpers of a host (hostd/helpers.ts). Free of zod and node imports: the app bundles it.
export type { HelperId } from '../params-base-schema.ts'
export type { Helper } from '../params-helper-schema.ts'

export const MAX_HELPERS = 50 // on a host
export const HELPER_CHARS = 20_000 // an instruction's
