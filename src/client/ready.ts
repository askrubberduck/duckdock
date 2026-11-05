// The readiness card's words (protocol.ts FactoryReady), the app's and the TUI's alike: a fact's label and its detail
// or what to fix in the ticket, the gate's judgment, and the line's settings as tags.
import type { FactoryFact, FactoryJudgment, FactoryReady, FactoryReadyRow, FactoryState } from "../protocol.ts";
import { kindName, t } from "../i18n/index.ts";

export function factText(f: FactoryFact): { label: string; text: string } {
  if (f.id === "epic") return { label: t("factory.ready.notEpic"), text: f.ok ? "" : t("factory.ready.epicFix", { n: Number(f.detail) }) };
  const label = t(`factory.ready.${f.id}`);
  if (f.id === "open") return { label, text: f.ok ? f.detail : t("factory.ready.lineClosed", { state: f.detail }) };
  if (f.id === "criteria") return { label, text: f.ok ? t("factory.ready.criteriaN", { n: Number(f.detail) }) : t("factory.ready.criteriaFix") };
  if (f.id === "kind") return { label, text: f.ok ? kindName(f.detail) : f.detail ? t("factory.ready.kindFix", { kind: f.detail }) : t("factory.ready.kindNone") };
  if (f.id === "blockers") return { label, text: f.ok ? t("factory.ready.none") : t("factory.ready.blockersFix", { keys: f.detail }) };
  return { label, text: f.ok ? "" : f.detail === "report" ? t("factory.ready.lineReport") : t("factory.ready.lineOn", { state: t(`factory.state.${f.detail as FactoryState}`) }) };
}
// A closed ticket never goes, whatever is fixed in it: then that alone (hostd refuses it first too).
const closed = (r: FactoryReadyRow) => r.facts.find((f) => f.id === "open" && !f.ok);
// What to fix in the ticket before it can go: its red facts' texts.
export const fixesOf = (r: FactoryReadyRow) => { const c = closed(r); return (c ? [c] : r.facts.filter((f) => !f.ok)).map((f) => factText(f).text).join("; "); };
export const fixLine = (r: FactoryReadyRow) => (closed(r) ? fixesOf(r) : t("factory.ready.fix", { what: fixesOf(r) }));
export const judgment = (r: FactoryReady) => t("factory.ready.gateDecides", { who: r.line.gate ?? t("factory.ready.you") });
// A judgment's label, and its model's advice (shadow: not admitted) or who decides it.
export const judgmentText = (r: FactoryReady, j: FactoryJudgment) => ({ label: t(`factory.ready.j.${j.id}`),
  text: j.answer === null ? judgment(r) : t(j.shadow ? "factory.ready.shadow" : "factory.ready.advice", { answer: j.answer }) });
// host: the host's name; the protected paths the rows' briefs name, each once.
export function lineTags(r: FactoryReady, where: string): { text: string; warn?: true }[] {
  const l = r.line;
  return [{ text: where }, { text: l.route ? t("factory.ready.router") : t("factory.ready.builder", { agent: [l.agent, l.model].filter(Boolean).join(" ") }) },
    { text: l.inspector ? t("factory.ready.inspector", { agent: l.inspector }) : t("factory.ready.noInspector") },
    { text: t("factory.ready.limits", { turns: l.maxTurns, usd: l.maxUsd }) },
    ...[...new Set(r.rows.flatMap((x) => x.protected))].map((p) => ({ text: t("factory.ready.protected", { path: p }), warn: true as const })),
    ...(l.halted ? [{ text: t("factory.ready.halted"), warn: true as const }] : [])];
}
export const position = (r: FactoryReady) => t("factory.ready.position", { n: r.line.queued + 1, wip: r.line.wip });
// The card as markdown (the TUI's popup): the facts, an epic's rows each with theirs, the brief, the line.
export function readyDoc(r: FactoryReady, where: string): string {
  const facts = (x: FactoryReadyRow) => x.facts.map((f) => { const w = factText(f); return `- ${f.ok ? "✓" : "✗"} ${w.label}${w.text ? ` — ${w.text}` : ""}`; });
  const brief = (x: FactoryReadyRow) => [`_${t("factory.ready.tracker")}_`, "", "````text", x.brief, "````"];
  const one = !r.epic ? r.rows[0] : undefined;
  return [`## ${t("factory.ready.title")}`, "",
    ...(one ? facts(one) : [r.rows.length ? t("factory.ready.epic", { n: r.rows.length }) : t("factory.ready.noKids"), "",
      ...r.rows.flatMap((x) => [`### ${x.ready ? "✓" : "✗"} ${x.key} ${x.title}${x.kind ? ` · ${kindName(x.kind)}` : ""}`, "", ...facts(x), "", ...brief(x), ""])]),
    ...r.judgments.map((j) => { const w = judgmentText(r, j); return `- ? ${w.label} — ${w.text}`; }), "",
    ...(one && !one.ready ? [`**${fixLine(one)}**`, ""] : []),
    ...(one ? [`## ${t("factory.ready.brief")}`, "", ...brief(one), ""] : []),
    `## ${t("factory.ready.lineTitle")}`, "", lineTags(r, where).map((x) => (x.warn ? `**${x.text}**` : x.text)).join(" · "), "", `_${t("factory.ready.settings")}_ · ${position(r)}`].join("\n");
}
