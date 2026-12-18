// `mutagen sync list --template '{{json .}}'` (hostd/mutagen.ts), only the fields that it reads. A list of no session is
// []. An endpoint has its problems only while it is connected.
import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool, str } from './settings-schema.ts'

const endpoint = obj({
  connected: bool.nullish(),
  scanProblems: list(z.unknown()).nullish(),
  excludedScanProblems: n.nullish(),
  transitionProblems: list(z.unknown()).nullish(),
  excludedTransitionProblems: n.nullish(),
})
export const mutagenSessions = list(
  obj({
    name: str.nullish(),
    paused: bool.nullish(),
    status: str.nullish(), // watching, scanning, connecting-beta, halted-on-root-emptied, …
    alpha: endpoint.nullish(),
    beta: endpoint.nullish(),
    lastError: str.nullish(), // why the last connection ended; none once it is back
    successfulCycles: n.nullish(), // since the last connection
    conflicts: list(z.unknown()).nullish(),
    excludedConflicts: n.nullish(),
  }),
)
