// `mutagen sync list --template '{{json .}}'` (hostd/folders/mutagen.ts), only the fields that it reads. A list of no session is
// []. An endpoint has its problems only while it is connected.
import { list, n, obj } from './external/external.ts'
import { bool, str } from './settings.ts'

const problems = list(obj({ path: str.nullish(), error: str.nullish() })).nullish()
// new: what is at path now; none: nothing. digest: a file's SHA-1.
const changes = list(
  obj({ path: str.nullish(), new: obj({ kind: str.nullish(), digest: str.nullish() }).nullish() }),
).nullish()
const endpoint = obj({
  connected: bool.nullish(),
  scanProblems: problems,
  excludedScanProblems: n.nullish(),
  transitionProblems: problems,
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
    conflicts: list(obj({ root: str.nullish(), alphaChanges: changes, betaChanges: changes })).nullish(),
    excludedConflicts: n.nullish(),
  }),
)
