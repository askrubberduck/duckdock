/** @jsxImportSource react */
// Small components whose markup or behavior repeats: IconButton, Dialog, Confirm, Stat. Everything else is a
// class in ui.css (banner, badge, dot, card, table, spin).
import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { t } from "../../i18n/index.ts";
import { Icon, type IconName } from "./icons.tsx";

// Borderless square button; label is its tooltip and accessible name.
export const IconButton = ({ icon, label, className = "", ...rest }: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" className={`x ${className}`} title={label} aria-label={label} {...rest}><Icon name={icon} /></button>
);

const FOCUSABLE = "button:not(:disabled), input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";

// Modal panel over a backdrop. Focus moves in on open (unless a child took it), Tab cycles inside, and
// focus returns where it was on close. A backdrop click calls onClose when given; Esc is the caller's.
export function Dialog({ className = "", onClose, children, onKeyDown, ...rest }: { onClose?: () => void; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    if (!el.contains(document.activeElement)) el.focus();
    return () => {
      const a = document.activeElement;
      if (!a || a === document.body || el.contains(a)) prev?.focus?.();
    };
  }, []);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={ref} role="dialog" aria-modal="true" tabIndex={-1} className={`modal ${className}`} {...rest} onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.key !== "Tab" || e.defaultPrevented) return;
        const all = [...ref.current!.querySelectorAll<HTMLElement>(FOCUSABLE)];
        const edge = e.shiftKey ? all[0] : all.at(-1);
        if (!all.length || document.activeElement === edge || document.activeElement === ref.current) {
          e.preventDefault();
          (e.shiftKey ? all.at(-1) : all[0])?.focus();
        }
      }}>{children}</div>
    </div>
  );
}

// Drag handle on the inner edge of a side column or the dock (its parent): edge is the parent's edge it sits on. The
// width (the dock's height) is set live while dragging and saved on release; a drag that loses its pointer or the window
// (a release missed outside it) is undone, unsaved. Double-click, Home or Enter resets it (undefined), ←/→ (↑/↓) step 16px.
export function Resizer({ edge, set, min, max, label }: {
  edge: "left" | "right" | "top"; set: (w: number | undefined) => void; min: number; max: () => number; label: string;
}) {
  const tall = edge === "top";
  const dim = tall ? "height" : "width";
  const at = (e: { clientX: number; clientY: number }) => (tall ? e.clientY : e.clientX);
  const ref = useRef<HTMLDivElement>(null);
  // moved: a click alone saves nothing; was: the inline width to restore; ac: the drag's window listener
  const drag = useRef<{ x: number; w: number; was: string; ac: AbortController; moved?: boolean } | null>(null);
  const col = () => ref.current!.parentElement!;
  const cur = () => col().getBoundingClientRect()[dim];
  const fit = (w: number) => Math.round(Math.min(Math.max(w, min), Math.max(min, max())));
  const toChat = edge === "right" ? 1 : -1; // moving toward the chat widens the column (raises the dock)
  const show = (w: number) => (col().style[dim] = `${w}px`, ref.current!.setAttribute("aria-valuenow", String(w)));
  const end = (save: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.ac.abort();
    if (!d.moved) return;
    if (save) set(fit(cur()));
    else col().style[dim] = d.was;
  };
  const cancel = () => end(false);
  useLayoutEffect(() => {
    const aria = () => {
      ref.current!.setAttribute("aria-valuenow", String(Math.round(cur())));
      ref.current!.setAttribute("aria-valuemax", String(Math.round(Math.max(min, max()))));
    };
    aria();
    addEventListener("resize", aria);
    return () => removeEventListener("resize", aria);
  });
  return (
    <div ref={ref} role="separator" aria-orientation={tall ? "horizontal" : "vertical"} aria-label={label} aria-valuemin={min} tabIndex={0}
      className={`resizer at-${edge}`} onDoubleClick={() => set(undefined)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const ac = new AbortController();
        addEventListener("blur", cancel, { signal: ac.signal });
        drag.current = { x: at(e), w: cur(), was: col().style[dim], ac };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!(e.buttons & 1)) return cancel(); // released where no pointerup reached us
        if (at(e) !== d.x) (d.moved = true, show(fit(d.w + toChat * (at(e) - d.x))));
      }}
      onPointerUp={() => end(true)} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={(e) => {
        if (e.key === "Home" || e.key === "Enter") return (e.preventDefault(), set(undefined));
        const [less, more] = tall ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (e.key !== less && e.key !== more) return;
        e.preventDefault();
        set(fit(cur() + (e.key === more ? 16 : -16) * toChat));
      }} />
  );
}

// A button that asks once more in place: label → "label?" + cancel (Esc cancels).
export function Confirm({ label, act, danger }: { label: string; act: () => unknown; danger?: boolean }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <span className="confirm" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setArmed(false))}>
      <button className="danger" onClick={() => (setArmed(false), act())}>{label}?</button>
      <button autoFocus onClick={() => setArmed(false)}>{t("common.cancel")}</button>
    </span>
  ) : <button className={danger ? "danger" : undefined} onClick={() => setArmed(true)}>{label}</button>;
}

// A diffstat: +added −removed (U+2212), coloured by ui.css's .add / .del.
export const Stat = ({ add, del, className, title }: { add: number; del: number; className?: string; title?: string }) => (
  <span className={className} title={title}><span className="add">+{add}</span> <span className="del">−{del}</span></span>
);
