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
