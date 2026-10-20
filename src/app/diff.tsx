/** @jsxImportSource react */
// Changes panel (lazy chunk: @pierre/diffs + shiki are big). Only the selected file is rendered, so a
// large patch costs one parse, not one highlighted DOM per file.
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useState } from "react";
import { notify, state, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { t, tn } from "../i18n/index.ts";
import type { DiffAt, DiffStat } from "../protocol.ts";
import type { DiffBase } from "../client/prs.ts";
import type { Confirm } from "./panel.tsx";
import { prefs } from "./settings.tsx";
import { Chip } from "./ui/menu.tsx";
import { IconButton } from "./ui/ui.tsx";

const CT: Record<string, string> = { new: "ok", deleted: "err", change: "warn" };

// chat: the selected chat; its turns can be picked instead of the whole branch. bases: what else the branch can be
// compared with (client/prs.ts diffBases), the default first among them unvalued. A file of the branch view goes back
// to how it is at that base (workspace.revert) where hostd says it can (stat.revertable), after a confirm; not in a
// folder workspace (canRevert false). branch: the workspace's live one; a switch hides reverts until the new diff.
export default function DiffView({ client, host, ws, branch, chat, tick, bases, confirm, onCount, canRevert }: {
  client: Client;
  host: string;
  ws: string;
  branch: string | null;
  chat?: { id: string; k: Key };
  tick: number;
  bases: DiffBase[];
  confirm: Confirm;
  onCount: (n: number) => void;
  canRevert: boolean;
}) {
  const [turn, setTurn] = useState<number | undefined>(undefined);
  const [base, setBase] = useState<string | undefined>(undefined);
  const [again, setAgain] = useState(0);
  const [res, asked] = useDiff(client, host, ws, branch, chat?.id, turn, base, `${tick}\0${again}`, onCount);
  const [idx, setIdx] = useState<number | null>(null);
  const last = chat && state.events.get(chat.k)?.findLast((e) => e.type === "turn_end");
  const turns = Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1);
  useEffect(() => {
    setTurn(undefined);
    setIdx(null);
  }, [chat?.k, ws]);
  useEffect(() => setBase(undefined), [ws, bases.map((b) => b.value).join("\0")]);

  const files = useMemo(() => (res ? parsePatchFiles(res.patch).flatMap((p) => p.files) : []), [res]);
  const f = idx === null ? undefined : files[Math.min(idx, files.length - 1)];
  const stat = (name: string) => res?.stat.find((s) => s.path === name);
  const sum = (k: "added" | "removed") => res?.stat.reduce((n, s) => n + s[k], 0) ?? 0;
  // One chip: the branch against a base (or the workspace's own), or a chat turn. "b:<branch>", "t:<n>", "": default.
  const pick = turn !== undefined ? `t:${turn}` : base !== undefined ? `b:${base}` : "";
  // An older hostd ignores base and sends no at: no bases then, so no diff is labeled with one it wasn't taken against.
  const known = bases.length > 0 && (base !== undefined || !res || !!res.at);
  const options = [
    ...(known ? bases.map((b) => ({ value: b.value === undefined ? "" : `b:${b.value}`, label: b.label, hint: b.hint })) : [{ value: "", label: t("diff.wholeBranch") }]),
    ...turns.map((n) => ({ value: `t:${n}`, label: t("diff.turn", { id: chat!.id, n }) })),
  ];
  const choose = (v: string) => (setIdx(null), setTurn(v.startsWith("t:") ? Number(v.slice(2)) : undefined), setBase(v.startsWith("b:") ? v.slice(2) : undefined));
  // Only a branch view's rows, while they are the diff now picked (not a previous workspace's or base's).
  const revertable = (s?: DiffStat) => canRevert && turn === undefined && res?.for === asked && !!res.at && !!s?.revertable;
  const revert = (s: DiffStat) => {
    const r = res!;
    confirm(t("diff.revertConfirm", { path: s.path }), t("diff.revert"), async () => {
      try {
        await client.call(host, "workspace.revert", { id: r.ws, path: s.path, ...(s.from !== undefined && { from: s.from }), at: r.at!, ...(r.base !== undefined && { base: r.base }) });
      } finally {
        setAgain((n) => n + 1);
      }
    });
  };

  function onKey(e: React.KeyboardEvent) {
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!d || (e.target as Element).closest?.("button") || !files.length) return;
    e.preventDefault();
    setIdx((i) => ((i ?? -1) + d + files.length) % files.length);
  }

  return (
    <div className="changes" tabIndex={0} onKeyDown={onKey}>
      <div className="panel-tools">
        <Chip value={pick} onChange={choose} options={options} prefix={known && turn === undefined ? t("diff.vs") : undefined} title={t("diff.baseTip")} />
        {turn !== undefined && <span className="dim small">{t("diff.turnNote")}</span>}
      </div>
      {res && files.length > 0 && (
        <div className="diff-sum small">
          <b className="grow">{tn("diff.files", files.length)}</b>
          <span className="add">+{sum("added")}</span> <span className="del">-{sum("removed")}</span>
        </div>
      )}
      <div className="diff-files">
        {res === null ? <div className="dim pad">{t("common.loading")}</div> : !files.length ? <div className="dim pad">{t("diff.noChanges")}</div> : null}
        {files.map((x, i) => {
          const s = stat(x.name);
          return (
            <div key={i} className={`row${x === f ? " sel" : ""}`} onClick={() => setIdx(x === f ? null : i)} title={x.name}
              ref={x === f ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
              <span className={`ct ${CT[x.type] ?? ""}`}>{x.type[0]}</span>
              <span className="name">{x.prevName ? `${x.prevName} → ` : ""}{x.name}</span>
              {s && <span className="small"><span className="add">+{s.added}</span> <span className="del">-{s.removed}</span></span>}
              {revertable(s) && <IconButton icon="undo" className="revert" label={t("diff.revertTip")} onClick={(e) => (e.stopPropagation(), revert(s!))} />}
            </div>
          );
        })}
      </div>
      {f && (
        <div className="diff-body">
          {f.hunks.length
            ? <FileDiff key={`${turn}-${f.name}`} fileDiff={f} options={{ theme: { dark: "pierre-dark", light: "pierre-light" }, themeType: prefs().theme, diffStyle: "unified" }} />
            : <div className="dim pad">{f.prevName ? t("diff.renamedFrom", { name: f.prevName }) : f.name}: {f.type === "rename-pure" ? t("diff.noContent") : t("diff.binary")}</div>}
        </div>
      )}
    </div>
  );
}

// The diff picked, fetched again whenever anything in asked changes (a refresh tick or a branch switch counts). for:
// what the shown diff was asked for; a revert goes to that workspace and base with the diff's own at (hostd refuses
// it if the tree's base, HEAD or branch moved), and only while it is still what is picked.
export function useDiff(client: Client, host: string, ws: string, branch: string | null, chatId: string | undefined, turn: number | undefined, base: string | undefined, tick: string, onCount: (n: number) => void) {
  const [res, setRes] = useState<{ patch: string; stat: DiffStat[]; at?: DiffAt; for: string; ws: string; base?: string } | null>(null);
  const asked = `${host}\0${ws}\0${branch ?? ""}\0${chatId ?? ""}\0${turn ?? ""}\0${base ?? ""}\0${tick}`;
  useEffect(() => {
    let live = true;
    const t = chatId !== undefined && turn !== undefined ? { sessionId: chatId, turn } : base !== undefined ? { base } : {};
    const at = { for: asked, ws, ...(base !== undefined && { base }) };
    client.call(host, "workspace.diff", { id: ws, ...t }).then(
      (r) => live && (setRes({ ...r, ...at }), turn === undefined && base === undefined && onCount(r.stat.length)),
      (e) => live && (setRes({ patch: "", stat: [], ...at }), notify(`✕ diff: ${e?.message ?? e}`)),
    );
    return () => void (live = false);
  }, [asked]);
  return [res, asked] as const;
}
