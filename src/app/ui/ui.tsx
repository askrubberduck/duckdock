/** @jsxImportSource react */
// Small components whose markup or behavior repeats: IconButton, Dialog, Confirm. Everything else is a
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

// A button that asks once more in place: label → "label?" + cancel (Esc cancels).
export function Confirm({ label, act, danger }: { label: string; act: () => unknown; danger?: boolean }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <span className="confirm" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setArmed(false))}>
      <button className="danger" onClick={() => (setArmed(false), act())}>{t("settings.confirm", { label })}</button>
      <button autoFocus onClick={() => setArmed(false)}>{t("settings.cancel")}</button>
    </span>
  ) : <button className={danger ? "danger" : undefined} onClick={() => setArmed(true)}>{label}</button>;
}
