/** @jsxImportSource react */
// The chat composer's command popup: while the text is "/" plus a name and no space, it lists matching commands.
import { useEffect, useState, type KeyboardEvent } from "react";
import type { Client } from "../client/types.ts";
import { t } from "../i18n/index.ts";
import type { SlashCommand } from "../protocol.ts";

// duckdock's own, run by main.tsx's send instead of being sent as text; they shadow an agent's same name.
const builtins = (): SlashCommand[] => [{ name: "compact", description: t("chat.slashCompact") }];

// Prefix matches first, then substring ones, each in list order (first of a name wins). null: not a name being typed.
export function slashMatches(cmds: SlashCommand[], text: string): SlashCommand[] | null {
  const q = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  if (q === undefined) return null;
  const all = cmds.filter((c, i) => cmds.findIndex((x) => x.name === c.name) === i);
  const at = (c: SlashCommand) => c.name.toLowerCase().indexOf(q);
  return [...all.filter((c) => at(c) === 0), ...all.filter((c) => at(c) > 0)];
}

const cache = new Map<string, SlashCommand[]>(); // by host/session: shown while a fresh list loads

export function useSlash(call: Client["call"], host: string | undefined, session: string | undefined, text: string, setText: (s: string) => void) {
  const key = host && session ? `${host}/${session}` : "";
  const typing = !!key && /^\/\S*$/.test(text);
  const [cmds, setCmds] = useState<SlashCommand[]>([]);
  const [idx, setIdx] = useState(0);
  const [shut, setShut] = useState<string | null>(null); // the text Esc closed it at
  // Asked on each opening: claude's list changes as skills are found.
  useEffect(() => {
    if (!typing) return;
    let live = true;
    setCmds(cache.get(key) ?? []);
    call(host!, "session.commands", { session: session! }).then((r) => (cache.set(key, r.commands), live && setCmds(r.commands)), () => {});
    return () => void (live = false);
  }, [key, typing]);
  useEffect(() => setIdx(0), [text]);

  const list = (typing && shut !== text && slashMatches([...builtins(), ...cmds], text)) || [];
  const pick = (c: SlashCommand) => setText(`/${c.name} `);
  // true: the key was the popup's.
  const onKey = (e: KeyboardEvent) => {
    if (!list.length) return false;
    const k = e.key;
    if (k === "ArrowDown" || k === "ArrowUp") setIdx((i) => (i + (k === "ArrowDown" ? 1 : list.length - 1)) % list.length);
    else if (k === "Tab" || (k === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)) pick(list[Math.min(idx, list.length - 1)]!);
    else if (k === "Escape") setShut(text);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const popup = list.length > 0 && (
    <div className="menu slash" role="listbox">
      {list.map((c, i) => (
        <div key={c.name} role="option" aria-selected={i === idx} className={`mi${i === idx ? " on" : ""}`}
          ref={(el) => void (i === idx && el?.scrollIntoView({ block: "nearest" }))}
          onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setIdx(i)} onClick={() => pick(c)}>
          <span className="mono">/{c.name}{c.argumentHint && <span className="dim"> {c.argumentHint}</span>}</span>
          <span className="mi-label dim">{c.description}</span>
        </div>
      ))}
    </div>
  );
  return { popup, onKey };
}
