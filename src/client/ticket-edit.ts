// The owner's own ticket edit (the app's ticket page, the TUI's e and l): the description split into its Kind line, its
// Acceptance criteria and the rest, put back together, and the save: nothing written when the tracker's copy changed
// since the edit opened (what changed instead), else one edit for title and description, a move for the status and a
// link per link change. The owner's: no approval asked (an agent's ticket_edit asks).
import { FACTORY_KINDS, type FactorySettings } from "../protocol.ts";
import { acceptanceOf, kindOfBody, type TicketView } from "../tickets.ts";

// A factory item's states off the line: its key free for a new run.
export const OFF_LINE: readonly string[] = ["merged", "kept", "escaped", "closed", "dropped", "accepted", "applied"];

// The kinds to pick: the built-in ones, then the project's own.
export const kindsFor = (c?: FactorySettings) => [...FACTORY_KINDS, ...Object.keys(c?.kinds ?? {}).filter((k) => !(FACTORY_KINDS as readonly string[]).includes(k)).sort()];

const KIND = /^Kind:[ \t]*(\S+)[ \t]*$/, FENCE = /^[ \t]*(```|~~~)/;
const HEAD = /^\s*(#+\s*)?(\*\*|__)?acceptance criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i;

// kind: "" none; crits: acceptanceOf's; rest: the text without the first Kind line and the criteria section (its
// heading to its list's end, as acceptanceOf reads it), outside fenced code both.
export function splitBody(body: string): { kind: string; crits: string[]; rest: string } {
  const lines = body.split("\n"), drop = new Set<number>();
  let fence = "", kindAt = -1, at = -1;
  for (const [i, l] of lines.entries()) {
    const f = FENCE.exec(l)?.[1];
    if (f && (!fence || fence === f)) { fence = fence ? "" : f; continue; }
    if (fence) continue;
    if (kindAt < 0 && KIND.test(l)) kindAt = i;
    if (at < 0 && HEAD.test(l)) at = i;
  }
  if (kindAt >= 0) drop.add(kindAt);
  if (at >= 0) {
    let end = at + 1, items = 0;
    for (; end < lines.length; end++) {
      const l = lines[end]!;
      if (/^\s*#/.test(l) || /^\s*(\*\*|__).+(\*\*|__):?\s*$/.test(l)) break;
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) items++;
      else if (items && l.trim() && !/^\s/.test(l)) break;
    }
    for (let i = at; i < end; i++) drop.add(i);
  }
  // the kept runs, each trimmed of blank lines at the seams, a blank line between
  const runs: string[][] = [[]];
  lines.forEach((l, i) => (drop.has(i) ? runs.push([]) : runs.at(-1)!.push(l)));
  const text = runs.map((r) => r.join("\n").replace(/^\s*\n|\s+$/g, "")).filter((r) => r.trim()).join("\n\n");
  return { kind: kindOfBody(body) ?? "", crits: acceptanceOf(body).map((c) => c.replace(/^\[[ xX]\]\s*/, "")), rest: text };
}

// The description again: the Kind line first, the rest, the criteria as a closing list.
export const joinBody = (kind: string, crits: string[], rest: string) =>
  [kind && `Kind: ${kind}`, rest.replace(/^\s*\n|\s+$/g, ""), crits.length && `## Acceptance criteria\n${crits.map((c) => `- ${c}`).join("\n")}`].filter(Boolean).join("\n\n");

// The new description for the form's parts: body itself while they are its own (nothing rewritten).
export function bodyOf(body: string, kind: string, crits: string[], rest: string): string {
  const s = splitBody(body), cs = crits.map((c) => c.trim()).filter(Boolean);
  const next = joinBody(kind.trim(), cs, rest);
  return next === joinBody(s.kind, s.crits, s.rest) ? body : next;
}

// What the tracker's copy changed since was: title, description, status, links, each with its two values.
export type Changed = { field: "title" | "body" | "state" | "links"; was: string; now: string };
const linksOf = (v: TicketView) => [...(v.blockedBy ?? []).map((x) => `⊘ ${x.key}`), ...(v.blocks ?? []).map((x) => `→ ${x.key}`), ...(v.related ?? []).map((x) => `~ ${x.key}`)].sort().join(", ");
export function changedSince(was: TicketView, now: TicketView): Changed[] {
  const pairs: [Changed["field"], string, string][] = [["title", was.ticket.title, now.ticket.title], ["body", was.body, now.body], ["state", was.ticket.state, now.ticket.state], ["links", linksOf(was), linksOf(now)]];
  return pairs.filter(([, a, b]) => a !== b).map(([field, a, b]) => ({ field, was: a, now: b }));
}

// The form's result: status a status id to move to; blockedBy and related the keys wanted (others unlinked, blocks
// links kept unless in unlink).
export interface TicketEdit { title: string; body: string; status?: string; blockedBy?: string[]; related?: string[]; unlink?: string[] }
export interface EditOps {
  view(key: string, origin?: string, refresh?: boolean): Promise<TicketView>;
  edit(key: string, e: { title?: string; body?: string }, origin?: string, was?: { title: string; body: string }): Promise<unknown>;
  move(key: string, status: string, origin?: string): Promise<unknown>;
  link(key: string, a: { blockedBy: string[]; relates: string[]; unlink: string[] }, origin?: string): Promise<unknown>;
}
// changed: the tracker's copy is not v any more, nothing written; else the writes made, in order (none: nothing to save).
export async function saveTicket(ops: EditOps, v: TicketView, e: TicketEdit, origin?: string): Promise<{ changed: Changed[] } | { wrote: string[] }> {
  const key = v.ticket.key, now = await ops.view(key, origin, true), changed = changedSince(v, now);
  if (changed.length) return { changed };
  const wrote: string[] = [], title = e.title.trim();
  const fields = { ...(title !== v.ticket.title && { title }), ...(e.body !== v.body && { body: e.body }) };
  if (Object.keys(fields).length) await ops.edit(key, fields, origin, { title: v.ticket.title, body: v.body }), wrote.push("edit");
  if (e.status) await ops.move(key, e.status, origin), wrote.push("move");
  const up = (ks?: string[]) => (ks ?? []).map((k) => k.trim().toUpperCase()).filter(Boolean);
  const had = { blockedBy: (v.blockedBy ?? []).map((x) => x.key.toUpperCase()), related: (v.related ?? []).map((x) => x.key.toUpperCase()) };
  const want = { blockedBy: e.blockedBy && up(e.blockedBy), related: e.related && up(e.related) };
  const one = (a: Partial<{ blockedBy: string[]; relates: string[]; unlink: string[] }>) => ops.link(key, { blockedBy: [], relates: [], unlink: [], ...a }, origin);
  const unlink = new Set(up(e.unlink));
  for (const f of ["blockedBy", "related"] as const) if (want[f]) had[f].filter((k) => !want[f]!.includes(k)).forEach((k) => unlink.add(k));
  for (const k of unlink) await one({ unlink: [k] }), wrote.push(`unlink ${k}`);
  for (const k of [...new Set(want.blockedBy ?? [])].filter((k) => !had.blockedBy.includes(k))) await one({ blockedBy: [k] }), wrote.push(`blockedBy ${k}`);
  for (const k of [...new Set(want.related ?? [])].filter((k) => !had.related.includes(k))) await one({ relates: [k] }), wrote.push(`relates ${k}`);
  return { wrote };
}

// The TUI's one file: the title, a blank line, the description; read back, empty: cancel (null). The description as
// it was where only the editor's closing newline differs.
export const fileOf = (v: Pick<TicketView, "ticket" | "body">) => `${v.ticket.title}\n\n${v.body}`;
export function parseFile(text: string, was: string): { title: string; body: string } | null {
  if (!text.trim()) return null;
  const nl = text.indexOf("\n"), title = (nl < 0 ? text : text.slice(0, nl)).trim();
  const body = nl < 0 ? "" : text.slice(nl + 1).replace(/^\n/, "");
  return { title, body: body.trimEnd() === was.trimEnd() ? was : body };
}
