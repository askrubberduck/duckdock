// Key gating shared by the window handler (main.tsx), pure so it is tested without a DOM.
type Mods = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean };

// The shortcut modifier: ⌘ on a Mac, where Ctrl keeps its emacs and terminal meaning; elsewhere Ctrl outside a
// terminal (Ctrl in one belongs to it) or the Super key.
export const isMod = (e: Mods, mac: boolean, inTerm: boolean) => e.metaKey || (!mac && e.ctrlKey && !inTerm);

// What a bare key answers for a pending approval: y allow, n deny, a asks before "always" (only where the request
// says what that grants). Never while a text field has focus (the composer too), never with a modifier.
export function approvalKey(e: Mods, editable: boolean, always: boolean): "allow" | "deny" | "askAlways" | null {
  if (editable || e.metaKey || e.ctrlKey || e.altKey) return null;
  return e.key === "y" ? "allow" : e.key === "n" ? "deny" : e.key === "a" && always ? "askAlways" : null;
}

// An IME is mid-composition: WebKit can deliver the confirming Enter with isComposing false but keyCode 229
// (https://bugs.webkit.org/show_bug.cgi?id=324380#c2), so both count. Such a key belongs to the IME.
export const imeKey = (e: { isComposing: boolean; keyCode: number }) => e.isComposing || e.keyCode === 229;

// What Enter in a terminal tab's line field (term.tsx) sends to the PTY: the text and a carriage return, as a
// terminal's own Enter would. Nothing mid-IME or with a modifier.
export const termLine = (e: Mods & { shiftKey: boolean; isComposing: boolean; keyCode: number }, text: string) =>
  e.key === "Enter" && !imeKey(e) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey ? `${text}\r` : null;
