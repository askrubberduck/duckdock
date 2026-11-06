// GitHub through the host's `gh`: its own login, or GH_TOKEN in the host env. No token is read or sent here.
import type { FactoryReview, PrCheck, PullRequest } from "../protocol.ts";
import { checkBranch, git, hasRef } from "./git.ts";
import { runFile } from "./proc.ts";

export const ghLimits = { timeoutMs: 30_000 };

// stdout, else an error saying what to do on this host. env: the host env layer, secrets resolved.
export async function gh(cwd: string, args: string[], env: Record<string, string>): Promise<string> {
  const { code, stdout, stderr } = await runFile(["gh", ...args], { cwd, env, timeoutMs: ghLimits.timeoutMs });
  if (code === 0) return stdout;
  if (code === 127) throw new Error("gh not found on this host; install GitHub CLI");
  if (code === 4 || /gh auth login|not logged in/i.test(stderr)) throw new Error("gh is not logged in; run `gh auth login` on this host");
  // The first line untrimmed: callers redact it, and a trim first could cut a secret's edge off its match. The whole
  // stderr rides along unredacted, for a caller that reads gh's answer out of it.
  throw Object.assign(new Error(stderr.split("\n").find((l) => l.trim()) || (code === null ? `gh: no answer within ${ghLimits.timeoutMs / 1000} s` : `gh ${args[0]}: exit ${code}`)), { stderr });
}

// statusCheckRollup holds CheckRuns (status, conclusion) and StatusContexts (state).
type Check = { status?: string; conclusion?: string; state?: string };
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
export function checksOf(rollup: Check[] | null | undefined): PullRequest["checks"] {
  if (!rollup?.length) return null;
  const s = rollup.map((c) => c.state ?? (c.status && c.status !== "COMPLETED" ? "PENDING" : (c.conclusion ?? "")));
  if (s.some((x) => FAILED.has(x))) return "fail";
  return s.some((x) => x === "PENDING" || x === "EXPECTED") ? "pending" : "pass";
}

// Links from GitHub go to a browser: http(s) only.
const web = (u: unknown) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : undefined);

// gh's rollup entries: CheckRun {name, status, conclusion, startedAt, completedAt, detailsUrl}, StatusContext
// {context, state, startedAt, targetUrl}.
export function checkList(rollup: any[] | null | undefined): PrCheck[] {
  return (rollup ?? []).map((c) => {
    const s = c.state ?? (c.status && c.status !== "COMPLETED" ? "PENDING" : (c.conclusion ?? ""));
    const state: PrCheck["state"] = FAILED.has(s) ? "fail" : s === "PENDING" || s === "EXPECTED" ? "pending" : s === "SKIPPED" || s === "NEUTRAL" ? "skipped" : "pass";
    const url = web(c.detailsUrl) ?? web(c.targetUrl);
    return { name: c.name ?? c.context ?? "", state, ...(c.startedAt && { startedAt: c.startedAt }), ...(c.completedAt && !c.completedAt.startsWith("0001") && { completedAt: c.completedAt }), ...(url && { url }) };
  });
}

export async function viewPr(cwd: string, n: number, env: Record<string, string>) {
  const j = JSON.parse(await gh(cwd, ["pr", "view", String(n), "--json", "body,statusCheckRollup"], env));
  return { body: String(j.body ?? ""), checks: checkList(j.statusCheckRollup) };
}

// The last 8 lines of a failed Actions check's log; url: its detailsUrl, github.com/<owner>/<repo>/actions/runs/<run>[/job/<job>].
export async function checkLog(cwd: string, url: string, env: Record<string, string>) {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url);
  if (!m) throw new Error("not a GitHub Actions check");
  const out = await gh(cwd, ["run", "view", ...(m[3] ? ["--job", m[3]] : [m[2]!]), "-R", m[1]!, "--log-failed"], env);
  const tail = out.split("\n").filter((l) => l.trim()).slice(-8).join("\n");
  if (!tail) throw new Error("gh printed no failed log");
  return tail;
}

// A PR's reviews and their threads (the first comment's review owns a thread), as factory.reviews' rounds less their
// changed paths. ponytail: the first 50 reviews and 100 threads; page when a PR has more.
const REVIEWS = "query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){"
  + "reviews(first:50){nodes{id url state submittedAt author{login} commit{oid}}}"
  + "reviewThreads(first:100){nodes{isResolved isOutdated path line originalLine comments(first:1){nodes{body url pullRequestReview{id}}}}}}}}";
const VERDICT: Record<string, FactoryReview["verdict"]> = { APPROVED: "approve", CHANGES_REQUESTED: "changes", COMMENTED: "comment" };
export function reviewRounds(j: any): Omit<FactoryReview, "changed">[] {
  const pr = j?.data?.repository?.pullRequest, threads: any[] = pr?.reviewThreads?.nodes ?? [];
  const sha = (x: unknown) => (typeof x === "string" && /^[0-9a-f]{40,64}$/.test(x) ? x : null);
  return ((pr?.reviews?.nodes ?? []) as any[]).filter((r) => VERDICT[r.state]).sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)))
    .map((r, n) => ({
      round: n + 1, reviewer: String(r.author?.login ?? "?"), sha: sha(r.commit?.oid), verdict: VERDICT[r.state]!, ts: Date.parse(r.submittedAt) || 0, url: web(r.url) ?? null,
      findings: threads.filter((x) => x.comments?.nodes?.[0]?.pullRequestReview?.id === r.id).map((x) => ({
        path: String(x.path ?? ""), line: typeof (x.line ?? x.originalLine) === "number" ? x.line ?? x.originalLine : null, text: String(x.comments.nodes[0].body ?? "").trim(),
        status: x.isOutdated ? "fixed" as const : x.isResolved ? "declined" as const : "open" as const, url: web(x.comments.nodes[0].url) ?? null,
      })),
    }));
}
export async function prReviews(cwd: string, n: number, env: Record<string, string>) {
  return reviewRounds(JSON.parse(await gh(cwd, ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", `n=${n}`, "-f", `query=${REVIEWS}`], env)));
}

// What stands in a PR's merge by rule (factory.ts mergeWait M4): its unresolved review threads, and the commits its
// changes-requested reviews were on. ponytail: the first 100 of each; page when a PR has more.
const OPEN_REVIEW = "query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){"
  + "reviews(last:100,states:CHANGES_REQUESTED){nodes{commit{oid}}} reviewThreads(first:100){nodes{isResolved}}}}}";
export async function prOpenReview(cwd: string, n: number, env: Record<string, string>) {
  const pr = JSON.parse(await gh(cwd, ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", `n=${n}`, "-f", `query=${OPEN_REVIEW}`], env))?.data?.repository?.pullRequest;
  if (!pr) throw new Error("gh api graphql: no pull request in the answer");
  return { unresolved: ((pr.reviewThreads?.nodes ?? []) as any[]).filter((t) => !t.isResolved).length, changes: ((pr.reviews?.nodes ?? []) as any[]).map((r) => String(r.commit?.oid ?? "")) };
}

const REVIEW: Record<string, PullRequest["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required" };
const MERGE: Record<string, PullRequest["mergeable"]> = { CLEAN: "clean", HAS_HOOKS: "clean", UNSTABLE: "blocked", BLOCKED: "blocked", BEHIND: "blocked", DRAFT: "blocked", DIRTY: "conflict" };

const toPr = (j: any, state: PullRequest["state"]): PullRequest => ({
  number: j.number,
  title: j.title ?? "",
  url: web(j.url) ?? "",
  author: j.author?.login ?? "",
  head: j.headRefName,
  base: j.baseRefName,
  state,
  draft: !!j.isDraft,
  crossRepo: !!j.isCrossRepository,
  review: REVIEW[j.reviewDecision] ?? null,
  checks: checksOf(j.statusCheckRollup),
  mergeable: MERGE[j.mergeStateStatus] ?? "unknown",
  updatedAt: j.updatedAt ?? "",
  ...(j.mergedAt && { mergedAt: j.mergedAt }),
});

const OPEN = "number,title,url,author,headRefName,baseRefName,isDraft,isCrossRepository,reviewDecision,statusCheckRollup,mergeStateStatus,updatedAt";
const MERGED = "number,title,url,author,headRefName,baseRefName,isCrossRepository,updatedAt,mergedAt";

// Open PRs, then the latest merged ones (for badges and auto-archive).
export async function listPrs(cwd: string, env: Record<string, string>): Promise<PullRequest[]> {
  const [open, merged] = await Promise.all([
    gh(cwd, ["pr", "list", "--state", "open", "--limit", "100", "--json", OPEN], env),
    gh(cwd, ["pr", "list", "--state", "merged", "--limit", "20", "--json", MERGED], env),
  ]);
  return [...JSON.parse(open).map((j: unknown) => toPr(j, "open")), ...JSON.parse(merged).map((j: unknown) => toPr(j, "merged"))];
}

// A merged PR's head and merge commit, both fetched here when missing; refused unless merged. gh's answer is kept:
// a merged PR never changes.
const merged = new Map<string, { head: string; merge: string; base: string }>();
export async function mergedPr(repo: string, n: number, env: Record<string, string>) {
  const key = `${repo}#${n}`;
  let m = merged.get(key);
  if (!m) {
    const v = JSON.parse(await gh(repo, ["pr", "view", String(n), "--json", "state,headRefOid,mergeCommit,baseRefName"], env));
    if (v.state !== "MERGED") throw new Error(`PR #${n} is ${String(v.state).toLowerCase()}, not merged`);
    const sha = (x: unknown) => (typeof x === "string" && /^[0-9a-f]{40,64}$/.test(x) ? x : null);
    const head = sha(v.headRefOid), merge = sha(v.mergeCommit?.oid);
    if (!head || !merge) throw new Error(`PR #${n}: gh gave no head or merge commit`);
    merged.set(key, (m = { head, merge, base: await checkBranch(repo, v.baseRefName) }));
  }
  const has = async (c: string) => (await git(repo, ["cat-file", "-e", `${c}^{commit}`]).then(() => true, () => false));
  if (!(await has(m.head))) await git(repo, ["fetch", "-q", "origin", `pull/${n}/head`], NO_PROMPT);
  if (!(await has(m.merge))) {
    // The base branch may be gone from origin (or moved off the merge); then the merge commit itself, by sha.
    await git(repo, ["fetch", "-q", "origin", `+refs/heads/${m.base}:refs/remotes/origin/${m.base}`], NO_PROMPT).catch(() => {});
    if (!(await has(m.merge))) await git(repo, ["fetch", "-q", "origin", m.merge], NO_PROMPT);
  }
  return m;
}

// What workspace.create and workspace.switch check out. startRef: the branch is new, created from startRef and
// tracking it. prBase: the PR's base branch, fetched to origin/<prBase>. occupied: the worktree dir that has the
// branch checked out already. ponytail: the remote is always origin; follow gh's base repo if forks need it.
export interface Target {
  branch: string;
  startRef?: string;
  prBase?: string;
  occupied?: string;
}

const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0" };

// env: for gh, asked only for a PR.
export async function resolveTarget(repo: string, t: { branch?: unknown; pr?: unknown }, env: () => Record<string, string>): Promise<Target> {
  const fetch = (src: string, dst: string) => git(repo, ["fetch", "-q", "origin", `+${src}:${dst}`], NO_PROMPT);
  let r: Target;
  if (t.pr !== undefined) {
    const n = t.pr;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error("pr must be a positive integer");
    const v = JSON.parse(await gh(repo, ["pr", "view", String(n), "--json", "headRefName,baseRefName,isCrossRepository,state"], env()));
    if (v.state !== "OPEN") throw new Error(`PR #${n} is ${String(v.state).toLowerCase()}`);
    const head = await checkBranch(repo, v.headRefName);
    const base = await checkBranch(repo, v.baseRefName);
    await fetch(`refs/heads/${base}`, `refs/remotes/origin/${base}`);
    if (v.isCrossRepository) {
      r = { branch: `pr/${n}`, prBase: base };
      if (!(await hasRef(repo, `refs/heads/pr/${n}`))) await git(repo, ["fetch", "-q", "origin", `pull/${n}/head:refs/heads/pr/${n}`], NO_PROMPT);
    } else {
      r = { branch: head, prBase: base };
      if (!(await hasRef(repo, `refs/heads/${head}`))) {
        await fetch(`refs/heads/${head}`, `refs/remotes/origin/${head}`);
        r.startRef = `origin/${head}`;
      }
    }
  } else {
    r = { branch: await checkBranch(repo, t.branch) };
    // Only on origin: refreshed (offline: as last fetched) and tracked.
    if (!(await hasRef(repo, `refs/heads/${r.branch}`)) && (await hasRef(repo, `refs/remotes/origin/${r.branch}`))) {
      await fetch(`refs/heads/${r.branch}`, `refs/remotes/origin/${r.branch}`).catch(() => {});
      r.startRef = `origin/${r.branch}`;
    }
  }
  // "worktree <dir>\nHEAD <sha>\nbranch refs/heads/<b>" per worktree, blank-line separated.
  for (const block of (await git(repo, ["worktree", "list", "--porcelain"])).split("\n\n")) {
    const lines = block.split("\n");
    if (lines.includes(`branch refs/heads/${r.branch}`)) r.occupied = lines[0]!.slice("worktree ".length);
  }
  return r;
}
