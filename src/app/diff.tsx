/** @jsxImportSource react */
// Changes panel (lazy chunk: @pierre/diffs + shiki are big), as Claude's changes view: the file list (flat or a
// folder tree), then every file's diff under a header that folds it; a file picked in the list scrolls the diff to it.
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { changedFiles, changeTree, diffParams, fileOrder, watchEdits, type ChangedFile } from "../client/changes.ts";
import { notify, state, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { t, tn } from "../i18n/index.ts";
import type { DiffAt, DiffCommit, DiffStat } from "../protocol.ts";
import type { DiffBase } from "../client/prs.ts";
import type { Confirm } from "./panel.tsx";
import { prefs } from "./settings.tsx";
import { Icon } from "./ui/icons.tsx";
import { Chip } from "./ui/menu.tsx";
import { Empty, IconButton } from "./ui/ui.tsx";

const CT: Record<ChangedFile["status"], string> = { A: "ok", D: "err", M: "warn", R: "accent" };
// ponytail: a file this big starts folded, so one generated file does not stall the panel; unfold renders it (one
// hostd cut, DiffStat.cut, has only its note to show and starts open).
const BIG = 1500;

// chat: the selected chat; what is not committed, one of the branch's commits (hostd lists them) or one of its turns
// can be picked instead of the whole branch. bases: what else the branch can be
// compared with (client/prs.ts diffBases), the default first among them unvalued. A file of the branch view goes back
// to how it is at that base (workspace.revert) where hostd says it can (revertable), after a confirm; not in a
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
  const [pick, setPick] = useState(""); // client/changes.ts diffParams
  const [again, setAgain] = useState(0);
  const [res, asked] = useDiff(client, host, ws, branch, chat?.id, pick, `${tick}\0${again}`, onCount);
  const branchView = pick === "" || pick.startsWith("b:");
  const [sel, setSel] = useState<string | null>(null); // a path: a refresh may list new files before it
  const [asTree, setAsTree] = useState(false);
  const [folded, setFolded] = useState<Map<string, boolean>>(new Map()); // by path; unset: BIG files only
  const heads = useRef(new Map<string, HTMLElement>());
  const last = chat && state.events.get(chat.k)?.findLast((e) => e.type === "turn_end");
  const turns = Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1);
  useEffect(() => {
    setPick("");
    setSel(null);
  }, [chat?.k, ws]);
  useEffect(() => setPick((p) => (p.startsWith("b:") ? "" : p)), [bases.map((b) => b.value).join("\0")]);
  // The workspace's chats editing: the diff asked again (client/changes.ts watchEdits).
  useEffect(() => watchEdits(client, host, ws, () => setAgain((n) => n + 1)), [host, ws]);

  const files = useMemo(() => (res ? changedFiles(res.patch, res.stat) : []), [res]);
  const order = fileOrder(files, asTree);
  const sum = (k: "added" | "removed") => files.reduce((n, f) => n + f[k], 0);
  const isOpen = (f: ChangedFile) => !(folded.get(f.path) ?? (!f.cut && f.added + f.removed > BIG));
  const fold = (f: ChangedFile) => setFolded((m) => new Map(m).set(f.path, isOpen(f)));
  // One chip: the branch against a base (or the workspace's own), what is not committed, a commit, or a chat turn.
  // An older hostd ignores base and sends no at: no bases then, so no diff is labeled with one it wasn't taken against.
  const known = bases.length > 0 && (pick.startsWith("b:") || !res || !!res.at);
  const options = [
    ...(known ? bases.map((b) => ({ value: b.value === undefined ? "" : `b:${b.value}`, label: b.label, hint: b.hint })) : [{ value: "", label: t("diff.wholeBranch") }]),
    { value: "u", label: t("diff.uncommitted") },
    ...(res?.commits ?? []).map((c) => ({ value: `c:${c.sha}`, label: `${c.sha.slice(0, 7)} ${c.subject}` })),
    ...turns.map((n) => ({ value: `t:${n}`, label: t("diff.turn", { id: chat!.id, n }) })),
  ];
  const choose = (v: string) => (setSel(null), setPick(v));
  // Only a branch view's rows, while they are the diff now picked (not a previous workspace's or base's).
  const revertable = (f: ChangedFile) => canRevert && branchView && res?.for === asked && !!res.at && !!f.revertable;
  const revert = (f: ChangedFile) => {
    const r = res!;
    confirm(t("diff.revertConfirm", { path: f.path }), t("diff.revert"), async () => {
      try {
        await client.call(host, "workspace.revert", { id: r.ws, path: f.path, ...(f.prev !== undefined && { from: f.prev }), at: r.at!, ...(r.base !== undefined && { base: r.base }) });
      } finally {
        setAgain((n) => n + 1);
      }
    });
  };
  const show = (f: ChangedFile) => (setSel(f.path), heads.current.get(f.path)?.scrollIntoView({ block: "start" }));
  const picked = files.find((f) => f.path === sel);

  function onKey(e: React.KeyboardEvent) {
    if ((e.target as Element).closest?.("button") || !files.length) return;
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    const at = picked ? order.indexOf(files.indexOf(picked)) : -1, n = order.length;
    if (d) show(files[order[at < 0 ? (d > 0 ? 0 : n - 1) : (at + d + n) % n]!]!);
    else if ((e.key === "Enter" || e.key === " ") && picked) fold(picked);
    else return;
    e.preventDefault();
  }

  const row = (i: number, depth: number, dir: boolean) => {
    const f = files[i]!;
    return (
      <div key={`f${i}`} className={`row${f === picked ? " sel" : ""}`} style={depth ? { paddingLeft: `${depth}em` } : undefined} onClick={() => show(f)} title={f.prev ? `${f.prev} → ${f.path}` : f.path}
        role="button" tabIndex={0} onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), show(f))}
        ref={f === picked ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
        <FileName f={f} dir={dir} />
        {revertable(f) && <IconButton icon="undo" className="revert reveal" label={t("diff.revertTip")} onClick={(e) => (e.stopPropagation(), revert(f))} />}
      </div>
    );
  };
  return (
    <div className="changes" tabIndex={0} onKeyDown={onKey}>
      <div className="panel-tools">
        <Chip value={pick} onChange={choose} options={options} prefix={known && branchView ? t("diff.vs") : undefined} title={t("diff.baseTip")} />
        {pick.startsWith("t:") && <span className="dim small">{t("diff.turnNote")}</span>}
      </div>
      {res && files.length > 0 && (
        <div className="diff-sum small">
          <b className="grow">{tn("diff.files", files.length)}</b>
          <span className="add">+{sum("added")}</span> <span className="del">−{sum("removed")}</span>
          <IconButton icon="folder" className={asTree ? "on" : ""} aria-pressed={asTree} label={t("diff.tree")} onClick={() => setAsTree((x) => !x)} />
        </div>
      )}
      <div className="diff-files">
        {res === null ? <Empty>{t("common.loading")}</Empty> : !files.length ? <Empty>{t("diff.noChanges")}</Empty> : null}
        {asTree
          ? changeTree(files).map((r) => (r.kind === "dir"
            ? <div key={`d${r.path}`} className="row dir dim" style={r.depth ? { paddingLeft: `${r.depth}em` } : undefined}><Icon name="folder" size={12} />{r.name}</div>
            : row(r.i, r.depth, false)))
          : order.map((i) => row(i, 0, true))}
      </div>
      {files.length > 0 && (
        <div className="diff-body">
          {order.map((i) => {
            const f = files[i]!, open = isOpen(f);
            return (
              <div key={f.path} className="diff-file">
                <div className={`row diff-head${f === picked ? " sel" : ""}`} ref={(el) => void (el ? heads.current.set(f.path, el) : heads.current.delete(f.path))} onClick={() => (setSel(f.path), fold(f))}>
                  <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
                  <FileName f={f} dir />
                </div>
                {open && (f.hunks
                  ? <Patch key={`${pick}-${f.patch}`} patch={f.patch} theme={prefs().theme} />
                  : <Empty>{f.prev ? `${t("diff.renamedFrom", { name: f.prev })}: ` : ""}{f.cut ? t("diff.tooLarge") : f.status === "R" ? t("diff.noContent") : t("diff.binary")}</Empty>)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// A file's line: its status, name, dir (dim), +N −M.
const FileName = ({ f, dir }: { f: ChangedFile; dir: boolean }) => (
  <>
    <span className={`ct ${CT[f.status]}`}>{f.status}</span>
    <span className="fname">{f.name}</span>
    <span className="dir">{dir && f.dir && <bdi>{f.dir}</bdi>}</span>
    <span className="small"><span className="add">+{f.added}</span> <span className="del">−{f.removed}</span></span>
  </>
);

// One file's patch, parsed and highlighted once it nears the screen: of hundreds of files only the few seen cost
// anything (all at once: seconds of long tasks). Until then a block of about its height. Its header is the row above.
// theme: a prop, so a theme switch gets past memo (FileDiff takes a new themeType, otherwise kept at the first one).
const Patch = memo(({ patch, theme }: { patch: string; theme: "system" | "light" | "dark" }) => {
  const el = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !el.current) return;
    const o = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (o.disconnect(), setSeen(true)), { rootMargin: "400px" });
    o.observe(el.current);
    return () => o.disconnect();
  }, [seen]);
  const fd = useMemo(() => (seen ? parsePatchFiles(patch)[0]?.files[0] : undefined), [patch, seen]);
  if (!seen) return <div ref={el} style={{ height: `${patch.split("\n").length * 20}px` }} />;
  return fd ?<FileDiff fileDiff={fd} options={{ theme: { dark: "pierre-dark", light: "pierre-light" }, themeType: theme, diffStyle: "unified", disableFileHeader: true }} /> : null;
});

// The diff picked, fetched again whenever anything in asked changes (a refresh tick or a branch switch counts). for:
// what the shown diff was asked for; a revert goes to that workspace and base with the diff's own at (hostd refuses
// it if the tree's base, HEAD or branch moved), and only while it is still what is picked.
// Its host down (the app starting, a reconnect): no toast, the last diff stays, and it is asked again once the host is back.
export function useDiff(client: Client, host: string, ws: string, branch: string | null, chatId: string | undefined, pick: string, tick: string, onCount: (n: number) => void) {
  const [res, setRes] = useState<{ patch: string; stat: DiffStat[]; at?: DiffAt; commits?: DiffCommit[]; for: string; ws: string; base?: string } | null>(null);
  const asked = `${host}\0${ws}\0${branch ?? ""}\0${chatId ?? ""}\0${pick}\0${tick}`;
  const up = state.hosts.find((h) => h.name === host)?.connected;
  useEffect(() => {
    let live = true;
    const t = diffParams(pick, chatId);
    const at = { for: asked, ws, ...("base" in t && { base: t.base }) };
    client.call(host, "workspace.diff", { id: ws, ...t }).then(
      (r) => live && (setRes({ ...r, ...at }), pick === "" && onCount(r.stat.length)),
      // the commits listed stay: the chip still offers them
      // serve or the host down: the rerun on reconnect fetches it
      (e: Error & { offline?: true }) => live && !e?.offline && state.hosts.find((h) => h.name === host)?.connected && (setRes((x) => ({ patch: "", stat: [], commits: x?.commits, ...at })), notify(`diff: ${e?.message ?? e}`, "error")),
    );
    return () => void (live = false);
  }, [asked, up]);
  return [res, asked] as const;
}
