/** @jsxImportSource react */
// Diff view (lazy chunk: @pierre/diffs + shiki are big). Only the selected file is rendered, so a
// large patch costs one parse, not one highlighted DOM per file.
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { notify, state, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";

export default function DiffView({ client, host, session, k }: { client: Client; host: string; session: string; k: Key }) {
  const [turn, setTurn] = useState<number | undefined>(undefined);
  const [patch, setPatch] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const last = state.events.get(k)?.findLast((e) => e.type === "turn_end");
  const turns = Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1);

  useEffect(() => {
    let live = true;
    setPatch(null);
    client.call(host, "session.diff", { session, turn }).then(
      (r) => live && setPatch(r.patch),
      (e) => notify(`✕ diff: ${e?.message ?? e}`),
    );
    return () => void (live = false);
  }, [host, session, turn]);

  const files = useMemo(() => (patch ? parsePatchFiles(patch).flatMap((p) => p.files) : []), [patch]);
  const f = files[Math.min(idx, files.length - 1)];
  const opts: (number | undefined)[] = [undefined, ...turns];

  function onKey(e: React.KeyboardEvent) {
    if (e.target instanceof HTMLSelectElement) return;
    const d = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!d) return;
    e.preventDefault();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") setIdx((i) => (i + d + files.length) % Math.max(files.length, 1));
    else setTurn(opts[(opts.indexOf(turn) + d + opts.length) % opts.length]);
  }

  return (
    <div className="diff" tabIndex={0} onKeyDown={onKey} ref={box}>
      <div className="diff-files">
        <select value={turn ?? ""} onChange={(e) => setTurn(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">branch</option>
          {turns.map((t) => <option key={t} value={t}>turn {t}</option>)}
        </select>
        {patch === null ? <div className="dim">loading…</div> : !files.length ? <div className="dim">no changes</div> : null}
        {files.map((x, i) => (
          <div key={i} className={`row${x === f ? " sel" : ""}`} onClick={() => setIdx(i)} title={x.name}
            ref={x === f ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
            <span className={`ct ct-${x.type}`}>{x.type[0]}</span> {x.prevName ? `${x.prevName} → ` : ""}{x.name}
          </div>
        ))}
      </div>
      <div className="diff-body">
        {f && (f.hunks.length
          ? <FileDiff key={`${turn}-${f.name}`} fileDiff={f} options={{ theme: "pierre-dark", diffStyle: "unified" }} />
          : <div className="dim pad">{f.prevName ? `renamed from ${f.prevName}` : f.name}: {f.type === "rename-pure" ? "no content change" : "binary or mode-only change"}</div>)}
      </div>
    </div>
  );
}
