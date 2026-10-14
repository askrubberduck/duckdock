/** @jsxImportSource react */
// Changes panel (lazy chunk: @pierre/diffs + shiki are big). Only the selected file is rendered, so a
// large patch costs one parse, not one highlighted DOM per file.
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useState } from "react";
import { notify, state, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { t } from "../i18n/index.ts";
import type { DiffStat } from "../protocol.ts";
import { prefs } from "./settings.tsx";
import { Chip } from "./ui/menu.tsx";

const CT: Record<string, string> = { new: "ok", deleted: "err", change: "warn" };

// chat: the selected chat; its turns can be picked instead of the whole branch.
export default function DiffView({ client, host, ws, chat, tick }: {
  client: Client;
  host: string;
  ws: string;
  chat?: { id: string; k: Key };
  tick: number;
}) {
  const [turn, setTurn] = useState<number | undefined>(undefined);
  const [res, setRes] = useState<{ patch: string; stat: DiffStat[] } | null>(null);
  const [idx, setIdx] = useState<number | null>(null);
  const last = chat && state.events.get(chat.k)?.findLast((e) => e.type === "turn_end");
  const turns = Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1);
  useEffect(() => {
    setTurn(undefined);
    setIdx(null);
  }, [chat?.k, ws]);

  useEffect(() => {
    let live = true;
    const t = chat && turn !== undefined ? { sessionId: chat.id, turn } : {};
    client.call(host, "workspace.diff", { id: ws, ...t }).then(
      (r) => live && setRes(r),
      (e) => live && (setRes({ patch: "", stat: [] }), notify(`✕ diff: ${e?.message ?? e}`)),
    );
    return () => void (live = false);
  }, [host, ws, chat?.id, turn, tick]);

  const files = useMemo(() => (res ? parsePatchFiles(res.patch).flatMap((p) => p.files) : []), [res]);
  const f = idx === null ? undefined : files[Math.min(idx, files.length - 1)];
  const stat = (name: string) => res?.stat.find((s) => s.path === name);

  function onKey(e: React.KeyboardEvent) {
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!d || (e.target as Element).closest?.("button") || !files.length) return;
    e.preventDefault();
    setIdx((i) => ((i ?? -1) + d + files.length) % files.length);
  }

  return (
    <div className="changes" tabIndex={0} onKeyDown={onKey}>
      <div className="panel-tools">
        <Chip value={turn === undefined ? "" : String(turn)} onChange={(v) => setTurn(v ? Number(v) : undefined)}
          options={[{ value: "", label: t("diff.wholeBranch") }, ...turns.map((n) => ({ value: String(n), label: t("diff.turn", { id: chat!.id, n }) }))]} />
        {turn !== undefined && <span className="dim small">{t("diff.turnNote")}</span>}
      </div>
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
