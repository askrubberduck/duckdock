/** @jsxImportSource react */
// The main area's All changes view (lazy chunk: @pierre/diffs + shiki are big), over the panel's model (changes.tsx):
// every file's diff under a sticky header that folds it; the file picked (the panel's list) is scrolled to. A gutter "+"
// (or a drag over it, or line numbers picked then "+") opens a comment box under the lines; its text goes to the chat's
// draft (main.tsx, under this view).
import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ChangedFile } from "../client/changes.ts";
import { t, tn } from "../i18n/index.ts";
import { BaseChip, type Changes, FileName, type LineRange, rangeLabel } from "./changes.tsx";
import { MOD } from "./keys.ts";
import { usePhone } from "./phone.tsx";
import { prefs, setPrefs } from "./settings.tsx";
import { Icon } from "./ui/icons.tsx";
import { type MenuItems, Seg } from "./ui/menu.tsx";
import { Empty, IconButton } from "./ui/ui.tsx";

// ponytail: a file this big starts folded, so one generated file does not stall the view; unfold renders it (one
// hostd cut, DiffStat.cut, has only its note to show and starts open).
const BIG = 1500;
type Box = { path: string; range: LineRange };
interface Acts { open: (b: Box) => void; close: () => void; submit: (b: Box, text: string) => void }

// comment: a comment's text for the file's lines, appended to the chat's draft.
export default function ChangesView({ c, menu, comment }: {
  c: Changes; menu: { dots: (items: () => MenuItems) => React.ReactNode; items: (f: ChangedFile) => MenuItems }; comment: (path: string, r: LineRange, text: string) => void;
}) {
  const [folded, setFolded] = useState<Map<string, boolean>>(new Map()); // by path; unset: BIG files only
  const [box, setBox] = useState<Box | null>(null);
  const heads = useRef(new Map<string, HTMLElement>());
  const phone = usePhone(), style = phone ? "unified" : prefs().diffStyle ?? "unified"; // a phone has no room for two sides
  const acts = useRef<Acts>(null!);
  acts.current = { open: setBox, close: () => setBox(null), submit: (b, text) => (comment(b.path, b.range, text), setBox(null)) };
  const { files, order } = c;
  const isOpen = (f: ChangedFile) => !(folded.get(f.path) ?? (!f.cut && f.added + f.removed > BIG));
  const fold = (f: ChangedFile) => setFolded((m) => new Map(m).set(f.path, isOpen(f)));
  useEffect(() => void (c.sel && heads.current.get(c.sel)?.scrollIntoView({ block: "start" })), [c.seek, !!c.res]); // and once the diff first comes
  return (
    <div className="all-changes">
      <div className="changes-tools">
        <BaseChip c={c} />
        {c.res && files.length > 0 && <span className="dim small">{tn("diff.files", files.length)} <span className="add">+{c.sum("added")}</span> <span className="del">−{c.sum("removed")}</span></span>}
        <span className="grow" />
        {!phone && <Seg name="diffStyle" value={style} onChange={(diffStyle) => setPrefs({ diffStyle })}
          options={[{ value: "unified", label: t("diff.unified") }, { value: "split", label: t("diff.split") }]} />}
      </div>
      {c.res === null ? <Empty>{t("common.loading")}</Empty> : !files.length && <Empty>{t("diff.noChanges")}</Empty>}
      <div className="diff-body">
        {order.map((i) => {
          const f = files[i]!, open = isOpen(f), items = () => menu.items(f);
          return (
            <div key={f.path} className="diff-file">
              <div className={`row diff-head${f.path === c.sel ? " sel" : ""}`} ref={(el) => void (el ? heads.current.set(f.path, el) : heads.current.delete(f.path))}
                title={f.prev ? `${f.prev} → ${f.path}` : f.path} onClick={() => (c.show(f.path, false), fold(f))}>
                <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
                <FileName f={f} dir />
                {c.revertable(f) && <IconButton icon="undo" className="revert" label={t("diff.revertTip")} onClick={(e) => (e.stopPropagation(), c.revert(f))} />}
                {menu.dots(items)}
              </div>
              {open && (f.hunks
                ? <Patch key={`${c.pick}-${f.patch}`} path={f.path} patch={f.patch} theme={prefs().theme} diffStyle={style} box={box?.path === f.path ? box.range : null} acts={acts} />
                : <Empty>{f.prev ? `${t("diff.renamedFrom", { name: f.prev })}: ` : ""}{f.cut ? t("diff.tooLarge") : f.status === "R" ? t("diff.noContent") : t("diff.binary")}</Empty>)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// The comment box under the lines: Esc cancels, ⌘/Ctrl+Enter comments.
function CommentBox({ path, range, acts }: { path: string; range: LineRange; acts: RefObject<Acts> }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // after the gutter click is done with the focus (autoFocus loses it to the diff)
  useEffect(() => void setTimeout(() => ref.current?.focus()), [range.start, range.end]);
  const submit = () => text.trim() && acts.current.submit({ path, range }, text);
  return (
    <div className="comment-box">
      <div className="dim small">{rangeLabel(range)}</div>
      <textarea ref={ref} rows={3} value={text} placeholder={t("diff.commentPlaceholder")} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), acts.current.close());
          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), submit());
        }} />
      <div className="actions">
        <button className="sm" onClick={() => acts.current.close()}>{t("common.cancel")}</button>
        <button className="primary sm" disabled={!text.trim()} onClick={submit}>{t("diff.comment")} <kbd>{MOD}↵</kbd></button>
      </div>
    </div>
  );
}

// One file's patch, parsed and highlighted once it nears the screen: of hundreds of files only the few seen cost
// anything (all at once: seconds of long tasks). Until then a block of about its height. Its header is the row above.
// theme: a prop, so a theme switch gets past memo (FileDiff takes a new themeType, otherwise kept at the first one).
// acts: a ref, so the memo holds across the view's renders. box: the comment box's lines here, under its last line.
const Patch = memo(({ path, patch, theme, diffStyle, box, acts }: {
  path: string; patch: string; theme: "system" | "light" | "dark"; diffStyle: "unified" | "split"; box: LineRange | null; acts: RefObject<Acts>;
}) => {
  const el = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !el.current) return;
    const o = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (o.disconnect(), setSeen(true)), { rootMargin: "400px" });
    o.observe(el.current);
    return () => o.disconnect();
  }, [seen]);
  const fd = useMemo(() => (seen ? parsePatchFiles(patch)[0]?.files[0] : undefined), [patch, seen]);
  const options = useMemo(() => ({
    theme: { dark: "pierre-dark", light: "pierre-light" }, themeType: theme, diffStyle, disableFileHeader: true,
    enableGutterUtility: true, enableLineSelection: true, onGutterUtilityClick: (range: LineRange) => acts.current.open({ path, range }),
  }), [theme, diffStyle, path]);
  const notes = useMemo(() => (box ? [{ side: box.endSide ?? box.side ?? "additions", lineNumber: box.endSide ? box.end : Math.max(box.start, box.end) } as const] : []), [box]);
  if (!seen) return <div ref={el} style={{ height: `${patch.split("\n").length * 20}px` }} />;
  return fd ? <FileDiff fileDiff={fd} options={options} lineAnnotations={notes} renderAnnotation={() => box && <CommentBox path={path} range={box} acts={acts} />} /> : null;
});
