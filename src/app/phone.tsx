/** @jsxImportSource react */
// The phone layout (DD-50, the design's mobile-*.html): a phone either way up is one column at a time, its four
// screens behind a bottom tab bar (Needs you, Factory, Work, Chats), the main actions in the thumb's reach. style.css's
// phone rules hang off html.phone (phoneDoc), so the stylesheet and the code read the one QUERY.
import { useSyncExternalStore } from "react";
import { t } from "../i18n/index.ts";
import { Icon, type IconName } from "./ui/icons.tsx";

export const PHONE = 600;
// narrow, or a touch screen this short: a phone on its side (844×390) is wider than PHONE
export const QUERY = `(max-width: ${PHONE - 1}px), (pointer: coarse) and (max-height: ${PHONE - 1}px)`;
const mq = () => globalThis.matchMedia?.(QUERY); // none in tests: the width alone
const onChange = (f: () => void) => {
  const m = mq();
  if (!m) return addEventListener("resize", f), () => removeEventListener("resize", f);
  return m.addEventListener("change", f), () => m.removeEventListener("change", f);
};
export const isPhone = () => mq()?.matches ?? (globalThis.innerWidth ?? Infinity) < PHONE;
export const usePhone = () => useSyncExternalStore(onChange, isPhone, isPhone); // the third: renderToStaticMarkup (tests)

// The page's state for the stylesheet (main.tsx's effect; returns its undo): html.phone, and on a phone the visual
// viewport's height as --vvh (the iOS keyboard shrinks it, not 100dvh), html.kb while the keyboard is up.
export function phoneDoc(phone: boolean) {
  const root = document.documentElement, vv = globalThis.visualViewport;
  root.classList.toggle("phone", phone);
  if (!phone || !vv) return () => root.classList.remove("phone");
  const on = () => (root.style.setProperty("--vvh", `${vv.height}px`), root.classList.toggle("kb", !(vv.scale > 1) && vv.height < innerHeight - 100)); // scale: not a pinch zoom
  on();
  vv.addEventListener("resize", on);
  vv.addEventListener("scroll", on);
  return () => {
    vv.removeEventListener("resize", on);
    vv.removeEventListener("scroll", on);
    root.style.removeProperty("--vvh");
    root.classList.remove("phone", "kb");
  };
}

export type PhoneTab = "needs" | "factory" | "work" | "chats";
const ICON: Record<PhoneTab, IconName> = { needs: "bell", factory: "layers", work: "listChecks", chats: "mail" };

// factory: the "factory" lab's two tabs; needs: Needs you's count, in accent.
export function PhoneTabs({ on, go, needs, factory }: { on: PhoneTab; go: (tab: PhoneTab) => void; needs: number; factory: boolean }) {
  const tabs: PhoneTab[] = factory ? ["needs", "factory", "work", "chats"] : ["work", "chats"];
  return (
    <nav className="tabbar" aria-label={t("phone.tabs")}>
      {tabs.map((x) => (
        <button key={x} className="ghost" aria-current={x === on ? "page" : undefined} onClick={() => go(x)}>
          <Icon name={ICON[x]} />{t(`phone.tab.${x}`)}{x === "needs" && needs > 0 && <span className="badge solid">{needs}</span>}
        </button>
      ))}
    </nav>
  );
}
