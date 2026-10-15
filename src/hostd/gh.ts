// GitHub through the host's `gh`: its own login, or GH_TOKEN in the host env. No token is read or sent here.
import type { PullRequest } from "../protocol.ts";
import { runFile } from "./proc.ts";

export const ghLimits = { timeoutMs: 30_000 };

// stdout, else an error saying what to do on this host. env: the host env layer, secrets resolved.
export async function gh(cwd: string, args: string[], env: Record<string, string>): Promise<string> {
  const { code, stdout, stderr } = await runFile(["gh", ...args], { cwd, env, timeoutMs: ghLimits.timeoutMs });
  if (code === 0) return stdout;
  if (code === 127) throw new Error("gh not found on this host; install GitHub CLI");
  if (code === 4 || /gh auth login|not logged in/i.test(stderr)) throw new Error("gh is not logged in; run `gh auth login` on this host");
  throw new Error(stderr.trim().split("\n")[0] || (code === null ? `gh: no answer within ${ghLimits.timeoutMs / 1000} s` : `gh ${args[0]}: exit ${code}`));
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

const REVIEW: Record<string, PullRequest["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required" };
const MERGE: Record<string, PullRequest["mergeable"]> = { CLEAN: "clean", HAS_HOOKS: "clean", UNSTABLE: "clean", BLOCKED: "blocked", BEHIND: "blocked", DRAFT: "blocked", DIRTY: "conflict" };

const toPr = (j: any, state: PullRequest["state"]): PullRequest => ({
  number: j.number,
  title: j.title ?? "",
  url: j.url ?? "",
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
