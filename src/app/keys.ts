// Key gating shared by the window handler (main.tsx), pure so it is tested without a DOM.
type Mods = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean };
// The pressed key as a character: what it types on a Latin layout (Dvorak, AZERTY: e.key), its US position (e.code)
// only where it types no Latin character (a Russian layout types "н" on y). Digits by position: AZERTY types "&" on 1.
// A letter is lower case (Caps Lock types "S"); keyOf puts ⇧ back.
const PUNCT: Record<string, string> = { Period: ".", Comma: ",", Slash: "/" };
export function keyChar(e: { key: string; code: string }) {
  const digit = /^Digit(\d)$/.exec(e.code)?.[1];
  if (digit) return digit;
  if (/^[\x21-\x7e]$/.test(e.key)) return e.key.toLowerCase();
  return /^Key([A-Z])$/.exec(e.code)?.[1]!.toLowerCase() ?? PUNCT[e.code] ?? e.key;
}
// A bare letter answer (y/n/a, h/b/c), lower case; undefined for anything else.
export const letter = (e: { key: string; code: string }) => {
  const c = keyChar(e);
  return /^[a-z]$/i.test(c) ? c.toLowerCase() : undefined;
};
// A key as a command's Cmd.key (main.tsx): an upper-case letter means ⇧; ⌘⇧/ is "?", its own command.
export function keyOf(e: { key: string; code: string; shiftKey: boolean }) {
  const k = keyChar(e);
  if ((k === "/" || k === "?") && e.shiftKey) return "?";
  return k.length === 1 ? (e.shiftKey ? k.toUpperCase() : k.toLowerCase()) : k;
}

// The shortcut modifier: ⌘ on a Mac, where Ctrl keeps its emacs and terminal meaning; elsewhere Ctrl outside a
// terminal (Ctrl in one belongs to it) or the Super key.
export const isMod = (e: Mods, mac: boolean, inTerm: boolean) => e.metaKey || (!mac && e.ctrlKey && !inTerm);
export const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
export const [MOD, SHIFT, ALT] = MAC ? ["⌘", "⇧", "⌥"] : ["Ctrl+", "Shift+", "Alt+"];
// A Cmd.key as shown: an upper-case letter means ⇧.
export const kbd = (k?: string) => k && `${MOD}${k === "Backspace" ? "⌫" : k === "?" ? `${SHIFT}/` : /^[A-Z]$/.test(k) ? `${SHIFT}${k}` : k.toUpperCase()}`;

// What a bare key answers for a pending approval: y allow, n deny, a asks before "always" (only where the request
// says what that grants). Never while a text field has focus (the composer too), never with a modifier.
export function approvalKey(e: Mods & { code: string }, editable: boolean, always: boolean): "allow" | "deny" | "askAlways" | null {
  if (editable || e.metaKey || e.ctrlKey || e.altKey) return null;
  const k = letter(e);
  return k === "y" ? "allow" : k === "n" ? "deny" : k === "a" && always ? "askAlways" : null;
}

// An IME is mid-composition: WebKit can deliver the confirming Enter with isComposing false but keyCode 229
// (https://bugs.webkit.org/show_bug.cgi?id=324380#c2), so both count. Such a key belongs to the IME.
export const imeKey = (e: { isComposing: boolean; keyCode: number }) => e.isComposing || e.keyCode === 229;

// What Enter in a terminal tab's line field (term.tsx) sends to the PTY: the text and a carriage return, as a
// terminal's own Enter would. Nothing mid-IME or with a modifier.
export const termLine = (e: Mods & { shiftKey: boolean; isComposing: boolean; keyCode: number }, text: string) =>
  e.key === "Enter" && !imeKey(e) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey ? `${text}\r` : null;
