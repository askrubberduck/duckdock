// The TUI's ticket page (main.tsx showTicket): the app's blocks in its order (work.tsx Item) as coloured lines. Header,
// needs-you bar, blockers; then task | execution side by side, or under 100 columns one column, execution first.
import { kindName, locale, t } from "../i18n/index.ts";
import {
  blockersOf,
  checklistOf,
  critsOf,
  needOf,
  pagePips,
  railOf,
  reviewLine,
  runsOf,
  type Need,
  type Pip,
  type Station,
} from "../client/lane.ts";
import type { Card } from "../client/work.ts";
import { hasPr } from "../client/ticket-lane.ts";
import { spent } from "../client/look.ts";
import type { AskOption, FactoryItem, FactoryLog, FactoryReview, FactoryWrite } from "../protocol.ts";
import { writeEditOf, writeText } from "../client/tools.ts";
import type { TicketView } from "../tickets.ts";

// A write batch at the gate, as its popup's text: each row [x] checked, [ ] unchecked (off) or [-] changed in the tracker
// since; its op, ticket and why, then an edit's diff or the agent's text, fenced (shown, never rendered).
export const writesDoc = (ws: FactoryWrite[], off: number[]) =>
  ws
    .map((w, n) => {
      const x = writeText(w),
        ed = writeEditOf(w);
      const body = ed
        ? [
            ed.title !== undefined ? `- ${ed.was}\n+ ${ed.title}` : "",
            ...(ed.body?.lines.map((l) => `${l.k} ${l.s}`) ?? []),
          ]
            .filter(Boolean)
            .join("\n")
        : x.text;
      return [
        `${w.changed ? "[-]" : off.includes(n) ? "[ ]" : "[x]"} ${n + 1} ${w.op.padEnd(8)} ${x.target}`,
        w.changed ? t("factory.writes.changed") : w.why,
        ...(body ? ["```", body, "```"] : []),
      ].join("\n");
    })
    .join("\n\n");

export const optionLine = (o: AskOption, k: number) =>
  `${k + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}`;

export type Tone = "text" | "dim" | "ok" | "err" | "warn" | "accent";
export type Seg = [string, Tone?];
export type Line = Seg[];
// c: the key's card (work.ts), a bare one off the board; i, log: its factory item and its host's journal; kids: a
// child's item on the line; cost: the card's spend, else its item's.
export interface LaneData {
  v: TicketView;
  c: Pick<Card, "key" | "workspaces" | "prs" | "turns">;
  i?: FactoryItem;
  log: FactoryLog[];
  kids: (key: string) => FactoryItem | undefined;
  cost?: number;
  reviews?: FactoryReview[];
}
export const WIDE = 100;

// The key's item: the latest of every connected host's line (factory.list by host).
type Lists = { h: string; r: { items: FactoryItem[]; log: FactoryLog[] } }[];
export const itemOf = (lists: Lists, k: string) =>
  lists
    .flatMap(({ h, r }) => r.items.filter((i) => i.key === k).map((i) => ({ h, i, log: r.log })))
    .sort((a, b) => b.i.updatedAt - a.i.updatedAt)[0];
// The review rounds of the PR of its current run as these lists have it, read again each time (hostd caches them): a
// new run without a PR has none, never the last run's. A failed read: none.
export const roundsFor = (
  lists: Lists,
  k: string,
  get: (host: string, p: { project: string; key: string }) => Promise<FactoryReview[]>,
): Promise<FactoryReview[]> => {
  const f = itemOf(lists, k);
  return f && hasPr(f.i, f.log) ? get(f.h, { project: f.i.project, key: k }).catch(() => []) : Promise.resolve([]);
};

const PIP: Record<Pip, Seg> = {
  d: ["●", "ok"],
  c: ["◉", "accent"],
  x: ["●", "err"],
  h: ["◐", "accent"],
  "": ["○", "dim"],
};
const MARK: Record<Station["mark"], Seg> = {
  d: ["●", "ok"],
  c: ["◉", "accent"],
  x: ["●", "err"],
  h: ["◐", "accent"],
  f: ["◌", "dim"],
}; // f: ahead, dashed
// cut to w columns (… at the cut), padded to w with pad
export function fit(l: Line, w: number, pad = false): Line {
  const out: Line = [];
  let n = 0;
  for (const [s, tone] of l) {
    if (n >= w) break;
    const room = w - n,
      cut = s.length > room ? `${s.slice(0, Math.max(0, room - 1))}…` : s;
    out.push([cut, tone]);
    n += cut.length;
  }
  return pad && n < w ? [...out, [" ".repeat(w - n)]] : out;
}
const pips = (p: Pip[]): Line => p.map((x) => PIP[x]);
const when = (ms?: number) =>
  ms
    ? new Date(ms).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";

// The needs-you bar's keys, by need (main.tsx binds them): the key, its word.
export const NEED_KEYS: Record<Need, [string, string][]> = {
  asking: [["a", "factory.answer"]],
  dispute: [
    ["k", "factory.keep"],
    ["x", "factory.dropCriterion"],
  ],
  ask: [["c", "work.openChat"]],
  delivered: [
    ["a", "factory.accept"],
    ["r", "factory.reject"],
  ],
  report: [["n", "factory.seen"]],
  waiting: [
    ["q", "factory.requeue"],
    ["d", "factory.drop"],
  ],
  watch: [["c", "work.openChat"]],
  busy: [],
};

export function laneLines(d: LaneData, cols: number): Line[] {
  const { v, c, i, log } = d,
    x = v.ticket;
  const crits = critsOf(v.body || i?.prompt || "", i?.verdict),
    passed = crits.filter((y) => y.mark === "pass").length;
  const bl = blockersOf(v, i),
    rail = railOf(c, i, log, d.reviews),
    need = i && needOf(i),
    review = c.prs.find((p) => p.review)?.review;
  const head: Line[] = [
    [
      [`‹ ${t("work.title")} › ${x.key} `, "text"],
      [x.title, "text"],
      [
        `   ${[i && kindName(i.kind), x.tracker, x.assignee ?? t("ticket.unassigned"), v.priority && `${t("ticket.priority")} ${v.priority}`, v.parent && `${t("ticket.parent")} ${v.parent}`].filter(Boolean).join(" · ")}`,
        "dim",
      ],
    ],
    [
      ...pips(pagePips(i, x)),
      [
        `  ${[
          i ? t(`factory.state.${i.state}`) : x.state,
          crits.length && `${t("page.criteria")} ${passed}/${crits.length}`,
          spent(c.turns ?? i?.turns ?? 0, d.cost ?? 0, true),
          `${t("page.runs")} ${runsOf(i, log)}`,
        ]
          .filter(Boolean)
          .join(" · ")}`,
      ],
      ...(review
        ? [
            [` · ${t("page.review")} `] as Seg,
            [t(`pr.review.${review}`), review === "approved" ? "ok" : review === "changes" ? "err" : "warn"] as Seg,
          ]
        : []),
    ],
  ];
  if (i && need) {
    const what =
      need === "asking"
        ? i.asking!.question
        : need === "dispute"
          ? i.dispute!.criterion
          : need === "ask"
            ? (i.ask!.questions[0]?.text ?? "")
            : need === "watch"
              ? (i.watch ?? "")
              : need === "waiting"
                ? (i.reason ?? "")
                : "";
    const keys = NEED_KEYS[need].map(([k, w]) => `${k} ${t(w as "factory.keep")}`).join(" · ");
    head.push([
      [`▌${t("page.needsYou")}  `, "warn"],
      [`${t(`page.need.${need}`)}${what ? `: ${what.replace(/\s+/g, " ")}` : ""}`, "warn"],
      [`   ${keys}`, "dim"],
    ]);
    if (need === "asking")
      head.push(...(i.asking!.options ?? []).map((o, k): Line => [[`  ${optionLine(o, k)}`, "warn"]]));
  }
  if (bl.list.length)
    head.push([
      ...bl.list.flatMap((b): Seg[] =>
        b.open
          ? [[`⛔ ${b.key} ${b.ticket?.state ?? t("page.open")}`, "err"], [` ${b.ticket?.title ?? ""}   `]]
          : [[`✓ ${b.key} ${b.ticket?.state ?? t("page.done")}   `, "dim"]],
      ),
      ...(bl.holds
        ? [
            [
              t(`page.holds.${bl.holds}`, {
                keys: bl.list
                  .filter((b) => b.open)
                  .map((b) => b.key)
                  .join(", "),
              }),
              "dim",
            ] as Seg,
          ]
        : []),
    ]);

  const task: Line[] = [[[t("page.task").toUpperCase(), "dim"]]];
  const body = v.body
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  task.push(
    ...body.slice(0, 6).map((l): Line => [[l]]),
    ...(body.length > 6 ? [[[`+${t("page.more")}`, "dim"]] as Line] : []),
    ...(!body.length ? [[[t("ticket.noBody"), "dim"]] as Line] : []),
  );
  if (crits.length)
    task.push(
      [],
      [[t("page.criteriaTitle").toUpperCase(), "dim"]],
      ...crits.flatMap((y): Line[] => [
        [
          [
            ` ${y.mark === "pass" ? "✓" : y.mark === "fail" ? "✗" : "○"} `,
            y.mark === "pass" ? "ok" : y.mark === "fail" ? "err" : "dim",
          ],
          [y.text],
        ],
        ...(y.mark === "fail" && y.evidence ? [[[`   ${y.evidence.replace(/\s+/g, " ")}`, "err"]] as Line] : []),
      ]),
    );
  const checks = checklistOf(v.body);
  if (v.children?.length || checks.length)
    task.push(
      [],
      [[t("page.subtasks").toUpperCase(), "dim"]],
      ...(v.children ?? []).map((k): Line => {
        const o = d.kids(k.key);
        return [
          [` ${k.key} `],
          [`${k.title} `],
          ...pips(pagePips(o, k)),
          [` ${o ? t(`factory.state.${o.state}`) : k.state}`, "dim"],
        ];
      }),
      ...(checks.length
        ? [
            [[` ${t("page.checklist")} ${checks.filter((y) => y.done).length}/${checks.length}`]] as Line,
            ...checks.map((y): Line => [[`  ${y.done ? "☑" : "☐"} ${y.text}`, y.done ? "dim" : "text"]]),
          ]
        : []),
    );
  if (v.blocks?.length || v.related?.length)
    task.push(
      [],
      [[t("page.links").toUpperCase(), "dim"]],
      ...(v.blocks?.length
        ? [[[` ${t("ticket.blocks")} `, "dim"], [v.blocks.map((y) => y.key).join(", ")]] as Line]
        : []),
      ...(v.related?.length
        ? [[[` ${t("ticket.related")} `, "dim"], [v.related.map((y) => y.key).join(", ")]] as Line]
        : []),
    );
  // the last comments, a line each (the tracker's text: shown, never run)
  if (v.comments.length)
    task.push(
      [],
      [[`${t("ticket.comments").toUpperCase()} (${v.comments.length})`, "dim"]],
      ...v.comments.slice(-3).map((y): Line => [[` ${y.author} `, "dim"], [y.body.replace(/\s+/g, " ")]]),
    );

  const exec: Line[] = [[[t("page.execution").toUpperCase(), "dim"]]];
  const ahead = rail.filter((s) => s.mark === "f"),
    timed = new Set<Line>(); // a station's line: its time kept, the rest cut
  for (const s of rail.filter((y) => y.mark !== "f")) {
    const label =
      s.kind === "run"
        ? t("page.st.run", { n: s.run ?? 1 })
        : s.review
          ? t("lane.card.review", { round: s.review.round })
          : s.kind === "ws"
            ? (s.ws!.ws.branch ?? s.ws!.ws.name)
            : t(`page.st.${s.kind}`);
    const detail = s.folded
      ? s.folded.map((y) => `${y.mark === "x" ? "✗" : "✓"} ${t(`page.st.${y.kind}`)}`).join(" · ")
      : s.kind === "run" && s.item
        ? spent(s.item.turns, s.item.costUsd, true)
        : s.review
          ? `${t(`lane.verdict.${s.review.verdict}`)} · ${reviewLine(s.review)}`
          : s.kind === "inspect" && s.verdict
            ? t("page.verdict", { k: s.verdict.criteria.filter((y) => y.pass).length, n: s.verdict.criteria.length })
            : (s.kind === "pr" || s.kind === "review") && s.pr
              ? `#${s.pr.number}${s.pr.review ? ` ${t(`pr.review.${s.pr.review}`)}` : ""}${s.kind === "pr" && s.pr.checks ? ` · ${t(`pr.checks.${s.pr.checks}`)}` : ""}`
              : s.kind === "merge" && s.reason && /^[0-9a-f]{40}$/.test(s.reason)
                ? s.reason.slice(0, 12)
                : s.kind === "ws"
                  ? s.ws!.host.name
                  : s.reason && !s.reason.startsWith("https://")
                    ? s.reason
                    : "";
    const l: Line = [
      MARK[s.mark],
      [` ${label.padEnd(10)} `, "text"],
      [detail, s.mark === "x" ? "err" : "dim"],
      ...(s.kind === "run" && s.item && need ? [[`  ${t("page.needsYou")}`, "warn"] as Seg] : []),
      [`  ${when(s.ts)}`, "dim"],
    ];
    (exec.push(l), timed.add(l));
    if (s.plan) {
      const k = s.plan.filter((y) => y.status === "done").length,
        n = s.plan.length,
        now = s.plan.find((y) => y.status === "active");
      exec.push([
        [
          `   ${t("page.plan")} ${"▰".repeat(Math.round((5 * k) / n))}${"▱".repeat(5 - Math.round((5 * k) / n))} ${k}/${n}${now ? ` ${now.text}` : ""}`,
          "dim",
        ],
      ]);
    }
    // a round's findings at path:line with their status, then the reviewer's conversation
    if (s.review)
      exec.push(
        ...s.review.findings.map((y): Line => [
          ["   └ ", "dim"],
          [`${t(`lane.find.${y.status}`)} `, y.status === "open" ? "warn" : y.status === "fixed" ? "ok" : "dim"],
          [`${y.path}${y.line !== null ? `:${y.line}` : ""} `, "text"],
          [y.text.replace(/\s+/g, " "), "dim"],
        ]),
        ...(s.review.url
          ? [
              [
                ["   ", "dim"],
                [`${t("lane.review.chat")} ${s.review.url}`, "dim"],
              ] as Line,
            ]
          : []),
      );
    if (s.verdict && !s.verdict.pass)
      exec.push(
        ...s.verdict.criteria
          .filter((y) => !y.pass)
          .map((y): Line => [
            ["   └ ", "dim"],
            [`✗ ${y.text}`, "err"],
          ]),
      );
  }
  exec.push(...ahead.map((s): Line => [MARK.f, [` ${t(`page.st.${s.kind}`)}`, "dim"]])); // one a line, as the stations behind

  const fitx = (l: Line, w: number): Line =>
    timed.has(l) && l.at(-1)![0].length < w ? [...fit(l.slice(0, -1), w - l.at(-1)![0].length), l.at(-1)!] : fit(l, w);
  const w = cols - 2,
    out = [...head.map((l) => fit(l, w)), []];
  if (cols < WIDE) return [...out, ...exec.map((l) => fitx(l, w)), [], ...task.map((l) => fit(l, w))];
  const lw = Math.floor((w - 3) * 0.45),
    rw = w - 3 - lw;
  for (let j = 0; j < Math.max(task.length, exec.length); j++)
    out.push([...fit(task[j] ?? [], lw, true), ["   "], ...fitx(exec[j] ?? [], rw)]);
  return out;
}
