// pr.list rows as the app and TUI show them: a workspace's PR and the stack around it.
import { t } from "../i18n/index.ts";
import type { PrCheck, PullRequest } from "../protocol.ts";

// The PR of a branch: pass the live one (workspace.status) once loaded, else Workspace.branch. An open PR wins,
// else the latest merged one, unless merged before since (Workspace.createdAt: a reused name's earlier PR). A fork PR
// matches only its local pr/<n> branch, never a same-named head.
export function prOf(prs: PullRequest[], branch: string | null | undefined, since?: number): PullRequest | undefined {
  if (!branch) return undefined;
  const mine = prs.filter((p) => (p.crossRepo ? branch === `pr/${p.number}` : p.head === branch));
  return (
    mine.find((p) => p.state === "open") ??
    mine
      .filter((p) => p.state === "merged" && !(since && p.mergedAt && Date.parse(p.mergedAt) < since))
      .sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""))[0]
  );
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
    level = open
      .filter((p) => !seen.has(p.number) && level.some((l) => p.base === l.head))
      .sort((a, b) => a.number - b.number);
    level.forEach((p) => seen.add(p.number));
  }
  const all = [...down, pr, ...up];
  return all.length > 1 ? all : null;
}

// A check's run time: 6s, 2m, 1h 5m. Running ones count to now; never started: none.
export function duration(c: PrCheck, now = Date.now()) {
  if (!c.startedAt) return "";
  const s = Math.max(
    0,
    Math.round(((c.completedAt ? Date.parse(c.completedAt) : now) - Date.parse(c.startedAt)) / 1000),
  );
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.round(s / 60)}m`
      : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}

// What the Changes tab can diff against, for an open PR: this PR's own branch (only what is not pushed to it), each
// PR below it in the stack, nearest first, then the trunk. value undefined: the workspace's own base, the nearest
// one below (the default).
export type DiffBase = { value?: string; label: string; hint: string };
export function diffBases(pr: PullRequest | undefined, stack: PullRequest[] | null): DiffBase[] {
  if (!pr || pr.state !== "open") return [];
  const below = stack
    ? stack
        .slice(
          0,
          stack.findIndex((p) => p.number === pr.number),
        )
        .toReversed()
    : [];
  const trunk = (stack?.[0] ?? pr).base;
  return [
    ...(pr.crossRepo ? [] : [{ value: pr.head, label: `#${pr.number}`, hint: t("diff.hintOwn") }]),
    ...below.map((p, i) =>
      i
        ? { value: p.head, label: `#${p.number}`, hint: t("diff.hintBelow") }
        : { label: `#${p.number}`, hint: t("diff.hintPr") },
    ),
    below.length ? { value: trunk, label: trunk, hint: t("diff.hintBelow") } : { label: trunk, hint: t("diff.hintPr") },
  ];
}

// The changes view's default pick (client/changes.ts diffParams): a merged PR's own changes, else the whole branch
// (after a merge, often empty: HEAD is on or past the base).
export const defaultPick = (pr: PullRequest | undefined) => (pr?.state === "merged" ? `p:${pr.number}` : "");

// Whether a hostd of this VERSION squash-merges (pr.merge, since 0.2.51); an older one answers "unknown method".
export const canSquash = (hostd: string | undefined) =>
  !!hostd && hostd.split("+")[0]!.localeCompare("0.2.51", undefined, { numeric: true }) >= 0;
