// A code forge (GitHub today) behind one port: hostd's PR, review, factory and repo calls go through it. An
// implementation is src/forge-<kind>.ts; forgeOf picks it by the repository. No UI imports: hostd uses it.
import { githubForge } from './forge-github.ts'
import type { FactoryReview, PrCheck, PrDetail, PullRequest, Result } from './protocol.ts'

// One call's context. cwd: the checkout the call runs in; env: the caller's env layer (the host env, with the project's
// GH_REPO where the call takes it); repo: the approved repository's key (host/owner/repo), null for a local origin.
export interface ForgeCx {
  cwd: string
  env: Record<string, string>
  repo?: string | null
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

// pr: a PR's number, or its URL as the factory stores it. Repo calls run in the home dir.
export interface ForgePort {
  readonly kind: 'github'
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
  edit(cx: ForgeCx, n: number, e: { title?: string; body?: string }): Promise<void>
  ready(cx: ForgeCx, pr: string): Promise<void>
  close(cx: ForgeCx, pr: string, comment?: string): Promise<void>
  updateBranch(cx: ForgeCx, pr: string): Promise<void>
  merge(cx: ForgeCx, pr: string, o: { squash?: boolean; sha?: string; admin?: boolean }): Promise<void>
  // long: the body goes on stdin (a PR's comment from the UI), else as an argument
  comment(cx: ForgeCx, pr: string, body: string, long?: boolean): Promise<void>
  noteEdit(cx: ForgeCx, id: string, body: string): Promise<void>
  noteDelete(cx: ForgeCx, id: string): Promise<void>
  reply(cx: ForgeCx, thread: string, body: string): Promise<void>
  resolve(cx: ForgeCx, thread: string, resolved: boolean): Promise<void>
  reviews(cx: ForgeCx, n: number): Promise<Omit<FactoryReview, 'changed'>[]>
  openReview(cx: ForgeCx, n: number): Promise<{ unresolved: number; changes: string[] }>
  // The git refspec that fetches PR n's head.
  refspec(n: number): string
  owners(env: Record<string, string>): Promise<string[]>
  repos(env: Record<string, string>, owner: string): Promise<Result<'gh.repos'>['repos']>
  missing(env: Record<string, string>, repo: string): Promise<boolean>
  clone(env: Record<string, string>, repo: string, dir: string): Promise<unknown>
  createRepo(env: Record<string, string>, repo: string, dir: string): Promise<string>
}

// The port of a repository (its key, host/owner/repo; null: a local origin).
export const forgeOf = (_repo: string | null): ForgePort => githubForge
