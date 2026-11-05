/** @jsxImportSource react */
// The phone layout (DD-50, the design's mobile-*.html): under PHONE px wide the app is one column at a time, its four
// screens behind a bottom tab bar (Needs you, Factory, Work, Chats), the main actions in the thumb's reach. style.css's
// @media (max-width: 599px) is the same line.
import { useSyncExternalStore } from "react";
import { t } from "../i18n/index.ts";
import { Icon, type IconName } from "./ui/icons.tsx";

export const PHONE = 600;
const onResize = (f: () => void) => (addEventListener("resize", f), () => removeEventListener("resize", f));
export const isPhone = () => (globalThis.innerWidth ?? Infinity) < PHONE;
export const usePhone = () => useSyncExternalStore(onResize, isPhone);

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
