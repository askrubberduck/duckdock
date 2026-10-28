/** @jsxImportSource react */
// Popup menu (dropdowns, right-click, chips), segmented buttons, and a filterable pick list (palette,
// folder picker). Menus are position:fixed at their anchor and flip to stay on screen.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fuzzy } from "../../client/store.ts";
import { t } from "../../i18n/index.ts";
import { imeKey } from "../keys.ts";
import { Icon } from "./icons.tsx";

// checked set: a radio item. null in a list: separator. sub: a submenu (→ / hover opens it). glyph: before the label;
// note: a second line under it; end: a control at the row's end (its clicks stay its own). bare: the glyph alone shows,
// the label is its name (a colour swatch).
interface MenuItem { label: string; bare?: boolean; hint?: string; title?: string; kbd?: string; danger?: boolean; disabled?: boolean; checked?: boolean; sub?: MenuItems; act?: () => void; glyph?: ReactNode; note?: ReactNode; end?: ReactNode }
export type MenuItems = (MenuItem | null)[];
export type Anchor = { x: number; y: number } | DOMRect;

export function Menu({ anchor, items, close, back }: { anchor: Anchor; items: MenuItems; close: () => void; back?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [pos, setPos] = useState<React.CSSProperties>({ left: -9999, top: 0 }); // measured offscreen; hidden would not take focus
  const [idx, setIdx] = useState(-1);
  const [open, setOpen] = useState<{ i: number; at: DOMRect } | null>(null);
  const radio = items.some((x) => x?.checked !== undefined);

  // On close, focus goes back to where it was (the composer, the opener) unless the action moved it.
  useLayoutEffect(() => {
    if (back) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    return () => {
      const a = document.activeElement;
      if (!a || a === document.body || el.contains(a)) prev?.focus?.();
    };
  }, []);
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    const a = anchor instanceof DOMRect ? anchor : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    // dropdown below the anchor, submenu beside it
    let left = back ? a.right : a.left;
    let top = back ? a.top : a.bottom;
    if (left + r.width > innerWidth - 4) left = Math.max(4, back ? a.left - r.width : innerWidth - 4 - r.width);
    if (top + r.height > innerHeight - 4) top = Math.max(4, (back ? innerHeight - 4 : a.top) - r.height);
    setPos({ left, top });
    ref.current!.focus();
  }, []);
  useEffect(() => {
    if (back) return; // the root menu's listener covers its submenus (DOM children)
    const down = (e: MouseEvent) => {
      const el = e.target as Element;
      // a click on the button that opened the menu toggles it instead
      if (!ref.current?.contains(el) && !el.closest?.('[aria-expanded="true"]')) close();
    };
    const blur = () => close();
    document.addEventListener("mousedown", down, true);
    window.addEventListener("blur", blur);
    return () => (document.removeEventListener("mousedown", down, true), window.removeEventListener("blur", blur));
  }, []);

  const live = items.flatMap((x, i) => (x && !x.disabled ? [i] : []));
  const openSub = (i: number) => setOpen({ i, at: rows.current[i]!.getBoundingClientRect() });
  const pick = (i: number) => {
    const it = items[i];
    if (!it || it.disabled) return;
    if (it.sub) return openSub(i);
    close();
    it.act?.();
  };
  return (
    <div ref={ref} role="menu" className="menu" tabIndex={-1} style={pos} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        const k = e.key;
        if (k === "ArrowDown" || k === "ArrowUp") {
          const n = live.indexOf(idx);
          setIdx(live[k === "ArrowDown" ? (n + 1) % live.length : n <= 0 ? live.length - 1 : n - 1] ?? -1);
        } else if (k === "Enter" || k === " ") idx >= 0 && pick(idx);
        else if (k === "ArrowRight" && items[idx]?.sub) openSub(idx);
        else if (k === "Escape" || (k === "ArrowLeft" && back)) back ? back() : close();
        else if (k !== "Tab") return;
        e.preventDefault();
      }}>
      {items.map((it, i) =>
        it ? (
          <div key={i} ref={(el) => void (rows.current[i] = el)} role={it.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={it.checked}
            aria-disabled={it.disabled} aria-label={it.bare ? it.label : undefined} title={it.title ?? (it.bare ? it.label : undefined)} className={`mi${i === idx ? " on" : ""}${it.danger ? " danger" : ""}${it.disabled ? " off" : ""}`}
            onMouseEnter={() => (setIdx(i), it.sub && !it.disabled ? openSub(i) : setOpen(null))} onClick={() => pick(i)}>
            {radio && <span className="mi-check">{it.checked && <Icon name="check" />}</span>}
            {it.glyph}
            {!it.bare && <span className="mi-label">{it.label}{it.hint && <span className="dim"> {it.hint}</span>}{it.note && <span className="mi-note">{it.note}</span>}</span>}
            {it.kbd && <kbd>{it.kbd}</kbd>}
            {it.end && <span onClick={(e) => e.stopPropagation()}>{it.end}</span>}
            {it.sub && <span className="dim"><Icon name="chevronRight" /></span>}
          </div>
        ) : <div key={i} className="mi-sep" role="separator" />,
      )}
      {open && <Menu anchor={open.at} items={items[open.i]!.sub!} close={close} back={() => (setOpen(null), ref.current?.focus())} />}
    </div>
  );
}

// A button that opens a dropdown menu; items are built when it opens. label: the name of an icon-only button (its tooltip too).
export function MenuButton({ items, children, className, title, label, disabled }: { items: () => MenuItems; children: ReactNode; className?: string; title?: string; label?: string; disabled?: boolean }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  return (
    <>
      <button type="button" className={className} title={title ?? label} aria-label={label} disabled={disabled} aria-haspopup="menu" aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()} // focus stays put; the menu returns it there
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}>{children}</button>
      {at && <Menu anchor={at} items={items()} close={() => setAt(null)} />}
    </>
  );
}

interface Choice<V extends string> { value: V; label: string; hint?: string; disabled?: boolean; title?: string }

// Current value + ▾, picks from a radio menu. name: also a hidden form field.
export function Chip<V extends string>({ value, options, onChange, prefix, name, title }: { value: V; options: Choice<V>[]; onChange: (v: V) => void; prefix?: string; name?: string; title?: string }) {
  const label = options.find((o) => o.value === value)?.label ?? value;
  return (
    <>
      {name && <input type="hidden" name={name} value={value} />}
      <MenuButton className="chip" title={title} items={() => options.map((o) => ({ label: o.label, hint: o.hint, disabled: o.disabled, checked: o.value === value, act: () => onChange(o.value) }))}>
        {prefix && <span className="dim">{prefix}</span>}{label}<Icon name="chevronDown" size={12} />
      </MenuButton>
    </>
  );
}

// Two or three exclusive options as joined buttons.
export function Seg<V extends string>({ value, options, onChange, name }: { value: V; options: Choice<V>[]; onChange: (v: V) => void; name?: string }) {
  return (
    <span className="seg" role="radiogroup" data-name={name}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} disabled={o.disabled} title={o.title}
          onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </span>
  );
}

// disabled: shown greyed, never picked. extra: a control at the row's end (its clicks stay its own).
export interface PickItem { id: string; label: string; group?: string; hint?: string; kbd?: string; badge?: string; glyph?: ReactNode; cls?: string; keywords?: string; disabled?: boolean; extra?: ReactNode }

// Matched characters of s (the fuzzy() subsequence, first fit) in bold.
function hl(s: string, q: string): ReactNode {
  if (!q) return s;
  let j = 0;
  return [...s].map((ch, i) => (j < q.length && ch.toLowerCase() === q[j] ? (j++, <b key={i}>{ch}</b>) : ch));
}

// Input + list filtered with fuzzy() on filter (default: the input), in item order with group headings.
// onKey runs first and may preventDefault to take the key.
export function PickList<T extends PickItem>({ items, q, setQ, filter = q, onPick, onKey, placeholder, empty }: {
  items: T[];
  q: string;
  setQ: (q: string) => void;
  filter?: string;
  onPick: (x: T) => void;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>, sel: T | undefined) => void;
  placeholder?: string;
  empty?: ReactNode;
}) {
  const [idx, setIdx] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const f = filter.toLowerCase();
  const shown = items.filter((x) => fuzzy(f, `${x.label} ${x.keywords ?? ""}`));
  const i = Math.max(0, Math.min(idx, shown.length - 1));
  const sel = shown[i];
  useEffect(() => setIdx(0), [f, items.length]);
  useLayoutEffect(() => void list.current?.querySelector(".sel")?.scrollIntoView({ block: "nearest" }), [i, f]);
  return (
    <div className="pick">
      <input autoFocus value={q} placeholder={placeholder} spellCheck={false} autoComplete="off" role="combobox" aria-expanded aria-controls="pick-list"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          onKey?.(e, sel);
          if (e.defaultPrevented) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIdx(Math.max(0, Math.min(shown.length - 1, i + (e.key === "ArrowUp" ? -1 : 1))));
          } else if (e.key === "Enter" && !imeKey(e.nativeEvent) && sel && !sel.disabled) {
            e.preventDefault();
            onPick(sel);
          }
        }} />
      <div className="pick-list" id="pick-list" role="listbox" ref={list}>
        {shown.map((x, n) => (
          <Fragment key={x.id}>
            {x.group && x.group !== shown[n - 1]?.group && <div className="pick-group">{x.group}</div>}
            <div role="option" aria-selected={n === i} aria-disabled={x.disabled} className={`row ${x.cls ?? ""}${x.disabled ? " off" : ""}${n === i ? " sel" : ""}`} onMouseMove={() => n !== i && setIdx(n)} onClick={() => !x.disabled && onPick(x)}>
              {x.glyph !== undefined && <span className="glyph">{x.glyph}</span>}
              <span className="name">{hl(x.label, f)}{x.hint && <span className="dim small"> {x.hint}</span>}</span>
              {x.badge && <span className="badge">{x.badge}</span>}
              {x.kbd && <kbd>{x.kbd}</kbd>}
              {x.extra}
            </div>
          </Fragment>
        ))}
        {!shown.length && <div className="pick-empty dim">{empty ?? t("pick.empty")}</div>}
      </div>
    </div>
  );
}
