// A code forge behind one port; an implementation is src/forge-<kind>.ts. No UI imports: hostd uses it.
import { azureForge } from './forge-azure.ts'
import { bitbucketForge } from './forge-bitbucket.ts'
import { githubForge } from './forge-github.ts'
import { gitlabForge } from './forge-gitlab.ts'
import { sourcecraftForge } from './forge-sourcecraft.ts'
import {
  FORGE_KINDS,
  FORGES,
  type FactoryReview,
  type ForgeCap,
  type ForgeAuth,
  type ForgeKind,
  HostError,
  forgeKind,
  type PrCheck,
  type PrDetail,
  type PullRequest,
  type Result,
} from './protocol.ts'
import type { HostSettings } from './settings-schema.ts'

// One call's context (settings.forge builds it). cwd: the checkout the call runs in; env: the host env layer; repo: the
// approved repository's key (host/owner/repo), null for a local origin. onOrigin: the project's remote is origin, so a
// forge CLI may pick among the remotes as it always did (gh's set-default, a fork's upstream); else the port names repo
// to it. pin: the call is on repo itself, whatever the CLI's default (the factory's).
export interface ForgeCx {
  cwd: string
  env: Record<string, string>
  repo: string | null
  onOrigin: boolean
  pin?: true
}

export type PrNeed = 'state' | 'merged' | 'target' | 'poll' | 'merge'

// A PR as the factory and the diff read it. checks: only when asked for.
export interface ForgePr {
  state: 'open' | 'merged' | 'closed'
  head: string | null
  headSha: string | null
  base: string | null
  mergeSha: string | null
  mergedAt: string | null
  draft: boolean | null
  mergeable: 'mergeable' | 'conflicting' | 'unknown' | null
  crossRepo: boolean
  checks: PrCheck[]
}

// A merged PR from a head branch (the factory's landed check).
export interface ForgeLanded {
  number: number
  mergeSha: string | null
  mergedAt: string | null
  base: string | null
  crossRepo: boolean
}

// pr: a PR's number, or its URL as the factory stores it. Repo calls run in the home dir. hostd calls no method of a
// cap the port lacks (prs.ts, protocol/forge.ts PR_CAP).
export interface ForgePort {
  readonly kind: ForgeKind
  readonly caps: readonly ForgeCap[]
  list(cx: ForgeCx): Promise<PullRequest[]>
  view(cx: ForgeCx, n: number): Promise<Omit<PrDetail, 'fetchedAt'>>
  // need: the facts the caller reads (an implementation may read more). state: state and head; merged: state, the
  // head and merge shas and the base; target: state, head, base and crossRepo; poll: the merged ones and mergedAt;
  // merge: poll's and the merge facts (draft, mergeable, checks).
  pr(cx: ForgeCx, pr: string, need: PrNeed): Promise<ForgePr>
  landed(cx: ForgeCx, head: string): Promise<ForgeLanded[]>
  checks(cx: ForgeCx, n: number): Promise<PrCheck[]>
  checkLog(cx: ForgeCx, url: string, all?: boolean): Promise<string>
  rerun(cx: ForgeCx, url: string): Promise<void>
  // Each group of checks (picked: failed ones) that reruns together, rerun; done with the group after it does.
  rerunFailed(cx: ForgeCx, picked: PrCheck[], done: (group: PrCheck[]) => void): Promise<void>
  // A draft PR from head, its title and body from the commits; an open one of head is adopted. Its URL.
  create(cx: ForgeCx, head: string): Promise<string | undefined>
  edit(cx: ForgeCx, n: number, e: { title?: string; body?: string; base?: string }): Promise<void>
  ready(cx: ForgeCx, pr: string): Promise<void>
  close(cx: ForgeCx, pr: string, comment?: string): Promise<void>
  updateBranch(cx: ForgeCx, pr: string): Promise<void>
  // stack: each open layer of pr's stack up to it (the stack cap)
  merge(cx: ForgeCx, pr: string, o: { squash?: boolean; sha?: string; admin?: boolean; stack?: boolean }): Promise<void>
  // long: the body goes on stdin (a PR's comment from the UI), else as an argument
  comment(cx: ForgeCx, pr: string, body: string, long?: boolean): Promise<void>
  noteEdit(cx: ForgeCx, id: string, body: string): Promise<void>
  noteDelete(cx: ForgeCx, id: string): Promise<void>
  reply(cx: ForgeCx, thread: string, body: string): Promise<void>
  resolve(cx: ForgeCx, thread: string, resolved: boolean): Promise<void>
  reviews(cx: ForgeCx, n: number): Promise<Omit<FactoryReview, 'changed'>[]>
  openReview(cx: ForgeCx, n: number): Promise<{ unresolved: number; changes: string[] }>
  // The git refspec that fetches PR n's head; branch: its head branch, for a forge with no ref of its PRs.
  refspec(n: number, branch: string | null): string
  // Its CLI's login on this host (FORGE_CLI), path: where the CLI is (null: not installed). A port with no CLI has none.
  auth?(path: string | null, env: Record<string, string>): Promise<ForgeAuth>
  owners(env: Record<string, string>): Promise<string[]>
  repos(env: Record<string, string>, owner: string): Promise<Result<'forge.repos'>['repos']>
  missing(env: Record<string, string>, repo: string): Promise<boolean>
  clone(env: Record<string, string>, repo: string, dir: string): Promise<unknown>
  createRepo(env: Record<string, string>, repo: string, dir: string): Promise<string>
}

// A forge hostd has no port for yet: each call fails with kind forge, its name in the text.
const unsupported = (kind: ForgeKind): ForgePort => {
  const no = () => Promise.reject(new HostError('forge', `${FORGES[kind].name} is not supported yet`))
  return {
    kind,
    caps: [],
    list: no,
    view: no,
    pr: no,
    landed: no,
    checks: no,
    checkLog: no,
    rerun: no,
    rerunFailed: no,
    create: no,
    edit: no,
    ready: no,
    close: no,
    updateBranch: no,
    merge: no,
    comment: no,
    noteEdit: no,
    noteDelete: no,
    reply: no,
    resolve: no,
    reviews: no,
    openReview: no,
    refspec: () => '',
    owners: no,
    repos: no,
    missing: no,
    clone: no,
    createRepo: no,
  }
}
const PORTS: Partial<Record<ForgeKind, ForgePort>> = {
  github: githubForge,
  azure: azureForge,
  bitbucket: bitbucketForge,
  gitlab: gitlabForge,
  sourcecraft: sourcecraftForge,
}
export const FORGE_PORTS = Object.values(PORTS)
// A forge's port by its kind (none yet: the refusing one).
export const portOf = (kind: ForgeKind): ForgePort => PORTS[kind] ?? unsupported(kind)
// FORGES' caps and the ports agree: forgeInfo calls a forge with caps supported.
for (const k of FORGE_KINDS)
  if (!FORGES[k].caps.length !== !PORTS[k]) throw new Error(`forges.ts: ${k}'s caps and port disagree`)

// The port of a repository (its key, host/owner/repo; null: a local origin), by forgeKind; forges: the host's [forges]
// setting.
export function forgeOf(repo: string | null, forges: HostSettings['forges']): ForgePort {
  const kind = forgeKind(repo ?? '', forges)
  return portOf(kind)
}
