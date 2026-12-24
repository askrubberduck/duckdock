// Why a factory item is where it is: the codes, their args and hostd's English for them. Free of zod and node imports: the app bundles it.
import { agentOffText } from './host.ts'

// Why an item is where it is (FactoryItem.why), what its merge or its release waits for (WaitData): hostd's code and its
// args, each code's arg names here. whyText says it in hostd's English (the log, its ticket's status); the clients say t(`factory.why.<code>`, args) and read the code, never the text. other: words that
// are no code's (the human's, an agent's, an error's), shown as they are. M1–M9, R2–R5: the [factory.merge],
// [factory.release] fact the item waits for (factOf).
export const FACTORY_WHY = {
  other: ['text'],
  unreadable: ['text'],
  notReady: ['fact', 'text'],
  unfit: ['text'],
  kindChanged: ['from', 'to'],
  clarify: ['note'],
  clarifyBy: ['by', 'note'],
  after: ['key'],
  noRule: [],
  drafted: [],
  autopassPaused: [],
  weekCap: ['spent', 'cap'],
  product: ['text'],
  injected: ['by'],
  goByRule: ['rule'],
  by: ['by'],
  byNote: ['by', 'note'],
  goBy: ['by'],
  goByNote: ['by', 'note'],
  readyHuman: [],
  blockers: ['keys', 'off'], // off: those of them that nobody put on the line
  blockerDead: ['key', 'state'],
  blockerNoTicket: ['key', 'state'],
  blockerBack: ['keys'],
  cycle: ['text'],
  outside: ['how'],
  moved: ['to'],
  split: ['keys'],
  splitSkipped: ['keys', 'skipped'],
  planSplit: ['keys'],
  raceLost: ['to'],
  raceOff: ['text'],
  deferred: ['by'],
  deferredNote: ['by', 'note'],
  killed: ['by'],
  killedNote: ['by', 'note'],
  interrupted: [],
  writesCut: [],
  writesRan: ['ran'],
  writesFailed: ['error', 'ran'],
  factory: ['text'],
  noSettings: [],
  badSettings: ['error'],
  turns: ['n'],
  usd: ['usd'],
  stall: ['n'],
  defect: ['text'],
  retry: ['text'],
  dirty: ['n'],
  protected: ['paths'],
  unlisted: [],
  poolOff: [],
  builderOff: [],
  builderBounds: [],
  agentOff: ['agent'],
  workspaceGone: [],
  checkFailed: ['how'],
  reviewFailed: ['ids'],
  reviewRepeat: ['ids', 'id', 'n'], // reviewFailed, the criterion id failed in the last n rounds, one after another
  sameWork: ['sha', 'ids'], // sent back by the human, claimed again with the commit that failed
  diverge: ['criterion', 'rounds', 'models'],
  rounds: ['n', 'ids'],
  worktreeMoved: [],
  noVerdict: [],
  noPlan: [],
  chatRemoved: [],
  reviewerRemoved: [],
  stuck: [],
  late: ['step', 'n'],
  stepFailed: ['step', 'how'],
  stepScript: ['step', 'name'],
  stepTree: ['step'],
  stepOut: ['step', 'text'],
  stepSilent: ['step'],
  stepChat: ['step', 'status'],
  stepRemoved: ['step'],
  outage: ['err'],
  chat: ['status'],
  reviewerChat: ['status'],
  plannerChat: ['status'],
  stopped: [],
  accepted: ['by'],
  acceptedNote: ['by', 'note'],
  rejected: ['by'],
  rejectedNote: ['by', 'note'],
  noBranch: [],
  noSha: [],
  originChanged: [],
  pr: ['url', 'n'],
  headMoved: ['sha'],
  candidate: ['sha'],
  already: ['ref'],
  landed: ['sha'],
  landedOutside: ['n', 'sha'],
  revert: ['sha'],
  reverted: ['by'],
  revertedNote: ['by', 'note'],
  M1: ['sha'],
  M2: ['head', 'sha'],
  M3none: ['sha'],
  M3: ['sha', 'failing', 'pending'],
  M3red: ['sha', 'failing', 'names'], // CI is over and failing
  M3test: ['sha', 'how'],
  M4: ['n'],
  M4changes: ['sha'],
  M4unread: ['text'],
  M5: ['paths', 'sha'],
  M5unlisted: ['sha'],
  M6: ['sha'],
  M7: ['text'],
  M7changed: [],
  M8: [],
  M9: ['state'],
  mergeQueue: ['key'],
  headHeld: ['wait'],
  conflict: ['base'],
  behind: ['base'],
  updating: ['base'],
  carried: ['sha'],
  ghWait: ['text'],
  ghFailed: ['text'],
  R2: ['list', 'key'],
  R3: ['sha'],
  R3dirty: ['sha'],
  R4none: [],
  R4: ['sha', 'how'],
  R5: ['sha'],
  releaseReady: ['sha'],
  recipeRunning: ['sha'],
  recipeFailed: ['sha', 'how'],
  noTag: ['sha'],
  released: ['tag'],
} as const satisfies Record<string, readonly string[]>
export type FactoryWhyCode = keyof typeof FACTORY_WHY
export type FactoryWhy = { code: FactoryWhyCode; args: Record<string, string | number> }
// What a journal row is (FactoryLog.code): its why's code, or a note's that is read again. A reader asks the code,
// never the text. toHuman, humanAnswered, askClosed: a builder's ask as it waits for the human; question…: its chat's
// own question. race, productResearch: an item that the line or the product put on. settled: an escape.
export type FactoryLogCode =
  | FactoryWhyCode
  | 'questionAsked'
  | 'questionOver'
  | 'questionDropped'
  | 'toHuman'
  | 'forHuman' // a wait of the human's that begins with no move
  | 'humanAnswered'
  | 'askClosed'
  | 'race'
  | 'productResearch'
  | 'settled'
// A journal row's words: a why, a note with its code, or a plain note.
export type FactoryLogWhy = FactoryWhy | { code: FactoryLogCode; text: string } | string | null
// A why with its code's args, checked against FACTORY_WHY.
export const because = <C extends FactoryWhyCode>(
  code: C,
  args: Record<(typeof FACTORY_WHY)[C][number], string | number>,
): FactoryWhy => ({ code, args })
// A failed review's park: a rework sends its builder what failed.
export const isReviewFail = (w: FactoryWhy | null | undefined) =>
  w?.code === 'reviewFailed' || w?.code === 'reviewRepeat' || w?.code === 'rounds' || w?.code === 'sameWork'
// The [factory.merge] or [factory.release] fact a why waits for (M1–M9, R2–R5), else undefined.
export const factOf = (w: FactoryWhy | null | undefined) =>
  w && /^[MR]\d/.test(w.code) ? w.code.slice(0, 2) : undefined
const waitsFor = (s: string) => `waits for ${s}`
// headHeld's wait (the step a merge queue head waited in, MergeStep.code) in words; the clients' factory.why.held.<wait>.
const HELD_WAIT = {
  pending: 'checks or a review',
  blocked: "GitHub's merge block to lift",
  updating: 'the branch update',
  gh: 'GitHub to answer',
}
export const isHeldWait = (x: unknown): x is keyof typeof HELD_WAIT =>
  typeof x === 'string' && Object.hasOwn(HELD_WAIT, x)
const WHY_TEXT: Record<FactoryWhyCode, (a: Record<string, string | number>) => string> = {
  other: (a) => `${a.text}`,
  unreadable: (a) => `ticket unreadable: ${a.text}`,
  notReady: (a) => `not ready: ${a.fact}: ${a.text}`,
  unfit: (a) => `ticket not ready: ${a.text}`,
  kindChanged: (a) =>
    `the ticket changed its kind from ${a.from} to ${a.to} since it was put on the line: back at the gate`,
  clarify: (a) => `clarify: ${a.note}`,
  clarifyBy: (a) => `clarify (${a.by}): ${a.note}`,
  after: (a) => `after ${a.key}`,
  noRule: () => 'no rule lets it go',
  drafted: () => 'the ticket had no criteria: the foreman wrote them, yours to check',
  autopassPaused: () => 'autopass paused',
  weekCap: (a) => `week cap ($${a.spent} of $${a.cap})`,
  product: (a) => `product ${a.text}`,
  injected: (a) => `${a.by}: instructions to the agent in the ticket: yours to judge`,
  goByRule: (a) => `go by rule ${a.rule}`,
  by: (a) => `by ${a.by}`,
  byNote: (a) => `by ${a.by}: ${a.note}`,
  goBy: (a) => `go by ${a.by}`,
  goByNote: (a) => `go by ${a.by}: ${a.note}`,
  readyHuman: () => 'ready: by the human',
  blockers: (a) => waitsFor(`${a.keys}`),
  blockerDead: (a) =>
    `blocker ${a.key} ${a.state}: mark ${a.key} done or drop the link in the tracker; it goes on by itself then`,
  blockerNoTicket: (a) => `blocker ${a.key} ${a.state} with no ticket: it never lands, so this task needs the human`,
  blockerBack: (a) => `blockers cleared (${a.keys}): back in the queue`,
  cycle: (a) => `${a.text}`,
  outside: (a) => `${a.how} outside`,
  moved: (a) => `moved to ${a.to} by the hub`,
  split: (a) => `split into its tickets: ${a.keys}`,
  splitSkipped: (a) => `split into its tickets: ${a.keys}; not put on: ${a.skipped}`,
  planSplit: (a) => `its plan split it into ${a.keys}`,
  raceLost: (a) => `lost the race to ${a.to}`,
  raceOff: (a) => `race over: ${a.text}`,
  deferred: (a) => `deferred by ${a.by}`,
  deferredNote: (a) => `deferred by ${a.by}: ${a.note}`,
  killed: (a) => `killed by ${a.by}`,
  killedNote: (a) => `killed by ${a.by}: ${a.note}`,
  interrupted: () => 'ticket create interrupted: check the tracker for a duplicate',
  writesCut: () => 'tracker writes interrupted: check the tracker for what ran',
  writesRan: (a) => `${a.ran}`,
  writesFailed: (a) => `${a.error}; ran: ${a.ran}`,
  factory: (a) => `factory: ${a.text}`,
  noSettings: () => 'no factory settings (is the project file still trusted?)',
  badSettings: (a) => `the trusted project file is broken: ${a.error}`,
  turns: (a) => `${a.n} turns`,
  usd: (a) => `over $${a.usd}`,
  stall: (a) => `${a.n} turns without a file change`,
  defect: (a) => `defect: ${a.text}`,
  retry: (a) => `retry: ${a.text}`,
  dirty: (a) => `${a.n} uncommitted change(s) after the claim`,
  protected: (a) => `protected paths changed: ${a.paths}`,
  unlisted: () => "could not list the branch's changed paths to check the protected ones",
  poolOff: () => "every model of the line's reviewer list is off",
  builderOff: () => "every model of the line's builder list is off",
  builderBounds: () => "no model of the line's builder list is in the human's spawn bounds",
  agentOff: (a) => agentOffText(String(a.agent)),
  workspaceGone: () => 'the workspace is gone',
  checkFailed: (a) => `check failed: ${a.how}`,
  reviewFailed: (a) => `review failed: ${a.ids}`,
  reviewRepeat: (a) => `review failed: ${a.ids}; ${a.id} failed ${a.n} rounds in a row`,
  sameWork: (a) => `the builder changed nothing: ${String(a.sha).slice(0, 12)} failed its review on ${a.ids}`,
  diverge: (a) =>
    `review loop diverged: ${a.criterion} failed ${a.rounds} rounds in a row, new evidence each time; models: ${a.models}`,
  rounds: (a) => `${a.n} review rounds failed, the last on ${a.ids}`,
  worktreeMoved: () => 'worktree changed during review',
  noVerdict: () => 'the reviewer gave no verdict',
  noPlan: () => 'the planner gave no plan',
  chatRemoved: () => 'its chat was removed',
  reviewerRemoved: () => 'its reviewer chat was removed',
  stuck: () => 'its work stopped: no agent runs, and no answer is due',
  late: (a) => `over the ${a.n} minutes of its step ${a.step}`,
  stepFailed: (a) => `the step ${a.step}: ${a.how}`,
  stepScript: (a) => `the step ${a.step}: the trusted settings have no script ${a.name} in [scripts.run]`,
  stepTree: (a) => `the step ${a.step}: the worktree is not the judged commit with a clean tree`,
  stepSilent: (a) => `the step ${a.step}: its agent gave no outcome`,
  stepChat: (a) => `the step ${a.step}: agent chat ${a.status}`,
  stepRemoved: (a) => `the step ${a.step}: its agent chat was removed`,
  stepOut: (a) => `the step ${a.step}: its $DUCKDOCK_OUT file: ${a.text}`,
  outage: (a) => `provider: ${a.err}; waiting`,
  chat: (a) => `chat ${a.status}`,
  reviewerChat: (a) => `reviewer chat ${a.status}`,
  plannerChat: (a) => `planner chat ${a.status}`,
  stopped: () => 'stopped by the human',
  accepted: (a) => `accepted by ${a.by}`,
  acceptedNote: (a) => `accepted by ${a.by}: ${a.note}`,
  rejected: (a) => `rejected by ${a.by}`,
  rejectedNote: (a) => (a.by === 'the human' ? `rejected: ${a.note}` : `rejected by ${a.by}: ${a.note}`),
  noBranch: () => 'the workspace has no branch',
  noSha: () => 'no candidate SHA',
  originChanged: () => "the project's origin changed; confirm it in settings",
  pr: (a) => `${a.url}`,
  headMoved: (a) => `PR head moved to ${a.sha}`,
  candidate: (a) => `${a.sha}`,
  already: (a) => `done already: ${a.ref}`,
  landed: (a) => `${a.sha}`,
  landedOutside: (a) => `${a.sha}`, // the landed SHA, as landed's: the held check and blockers read it
  revert: (a) => `revert ${a.sha}`,
  reverted: (a) => `reverted by ${a.by}`,
  revertedNote: (a) => `reverted by ${a.by}: ${a.note}`,
  M1: (a) => waitsFor(`M1 (no reviewer pass on every criterion at ${a.sha})`),
  M2: (a) => waitsFor(`M2 (the PR head is ${a.head}, not ${a.sha})`),
  M3none: (a) => waitsFor(`M3 (CI: no checks on ${a.sha} yet)`),
  M3: (a) =>
    waitsFor(
      `M3 (CI: ${[a.failing && `${a.failing} failing`, a.pending && `${a.pending} pending`].filter(Boolean).join(', ')} on ${a.sha})`,
    ),
  M3red: (a) => waitsFor(`M3 (CI: ${a.names} failed on ${a.sha})`),
  M3test: (a) => `M3: the test on the base failed at ${a.sha}: ${a.how}`,
  M4: (a) => waitsFor(`M4 (${a.n} unresolved review thread${a.n === 1 ? '' : 's'})`),
  M4changes: (a) => waitsFor(`M4 (changes requested on ${a.sha})`),
  M4unread: (a) => waitsFor(`M4 (review unreadable: ${a.text})`),
  M5: (a) => waitsFor(`M5 (protected paths changed: ${a.paths}: the human's accept on ${a.sha})`),
  M5unlisted: (a) =>
    waitsFor(
      `M5 (could not list the branch's changed paths to check the protected ones: the human's accept on ${a.sha})`,
    ),
  M6: (a) => waitsFor(`M6 (the human's accept on ${a.sha})`),
  M7: (a) => waitsFor(`M7 (ticket unreadable: ${a.text})`),
  M7changed: () => waitsFor("M7 (the ticket's kind or criteria changed since the run read them)"),
  M8: () => waitsFor('M8 (the ticket is canceled)'),
  M9: (a) => waitsFor(`M9 (GitHub: ${a.state})`),
  mergeQueue: (a) => waitsFor(`${a.key} (merge queue)`),
  headHeld: (a) =>
    `waited too long for ${isHeldWait(a.wait) ? HELD_WAIT[a.wait] : a.wait} at the head of the merge queue: the next PR goes first`,
  conflict: (a) => `the PR conflicts with ${a.base}`,
  behind: (a) => `the PR is behind ${a.base}, and its forge cannot update it`,
  updating: (a) => waitsFor(`the PR's update from ${a.base}`),
  carried: (a) => `updated from the base, same patch: the review holds at ${a.sha}`,
  ghWait: (a) => `waits: ${a.text}`,
  ghFailed: (a) => `failed: ${a.text}`,
  R2: (a) => waitsFor(`R2 (${a.list}: settle it)`),
  R3: (a) => waitsFor(`R3 (the candidate's tree at ${a.sha} is not clean)`),
  R3dirty: (a) => waitsFor(`R3 (the test left the candidate's tree at ${a.sha} dirty)`),
  R4none: () => waitsFor('R4 (no test in [factory.release])'),
  R4: (a) => waitsFor(`R4 (test failed on ${a.sha}: ${a.how})`),
  R5: (a) => waitsFor(`R5 (the human's sign-off on ${a.sha})`),
  releaseReady: (a) => `ready at ${a.sha}`,
  recipeRunning: (a) => `recipe running on ${a.sha}`,
  recipeFailed: (a) => `recipe failed on ${a.sha}: ${a.how}`,
  noTag: (a) => `recipe ran on ${a.sha}, but no version tag contains it`,
  released: (a) => `released in ${a.tag}`,
}
// A journal row's code and text.
export const loggedAs = (w: FactoryLogWhy): { code: FactoryLogCode | null; reason: string | null } =>
  w === null || typeof w === 'string'
    ? { code: null, reason: w }
    : { code: w.code, reason: 'text' in w ? w.text : whyText(w) }
// Total: a code none of FACTORY_WHY's (a value stored by another build) says itself as other does, its text or its JSON.
export const whyText = (w: FactoryWhy) =>
  Object.hasOwn(WHY_TEXT, w.code)
    ? WHY_TEXT[w.code](w.args)
    : typeof w.args?.text === 'string'
      ? w.args.text
      : JSON.stringify(w)
