// pr.list rows as the app and TUI show them: a workspace's PR and the stack around it.
import type { PullRequest } from "../protocol.ts";

// The PR of a branch: pass the live one (workspace.status) once loaded, else Workspace.branch. An open PR wins,
// else the latest merged one. A fork PR matches only its local pr/<n> branch, never a same-named head.
export function prOf(prs: PullRequest[], branch: string | null | undefined): PullRequest | undefined {
  if (!branch) return undefined;
  const mine = prs.filter((p) => (p.crossRepo ? branch === `pr/${p.number}` : p.head === branch));
  return mine.find((p) => p.state === "open") ?? mine.filter((p) => p.state === "merged").sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""))[0];
}

// The open stack around pr, bottom (based on trunk) to top: down through the PRs whose head is the base below,
// up through those based on a head above (siblings side by side, by number). null: pr has no open neighbour.
// Fork PRs are never part of one.
export function stackOf(prs: PullRequest[], pr: PullRequest): PullRequest[] | null {
  const open = prs.filter((p) => p.state === "open" && !p.crossRepo);
  const seen = new Set([pr.number]);
  const down: PullRequest[] = [];
  for (let cur = pr, below; (below = open.find((p) => p.head === cur.base && !seen.has(p.number))); cur = below) {
    seen.add(below.number);
    down.unshift(below);
  }
  const up: PullRequest[] = [];
  for (let level = [pr]; level.length; up.push(...level)) {
    level = open.filter((p) => !seen.has(p.number) && level.some((l) => p.base === l.head)).sort((a, b) => a.number - b.number);
    level.forEach((p) => seen.add(p.number));
  }
  const all = [...down, pr, ...up];
  return all.length > 1 ? all : null;
}
