// Key gating shared by the window handler (main.tsx), pure so it is tested without a DOM.
import { ANSWER_KEY } from '../client/chat/tools.ts'
type Mods = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }
// The pressed key as a character: what it types on a Latin layout (Dvorak, AZERTY: e.key), its US position (e.code)
// only where it types no Latin character (a Russian layout types "н" on y). Digits by position: AZERTY types "&" on 1.
// A letter is lower case (Caps Lock types "S"); keyOf puts ⇧ back.
const PUNCT: Record<string, string> = { Period: '.', Comma: ',', Slash: '/' }
export function keyChar(e: { key: string; code: string }) {
  const digit = /^Digit(\d)$/.exec(e.code)?.[1]
  if (digit) return digit
  if (/^[\x21-\x7e]$/.test(e.key)) return e.key.toLowerCase()
  return /^Key([A-Z])$/.exec(e.code)?.[1]!.toLowerCase() ?? PUNCT[e.code] ?? e.key
}
// A bare letter answer (y/n/a, h/b/c), lower case; undefined for anything else.
export const letter = (e: { key: string; code: string }) => {
  const c = keyChar(e)
  return /^[a-z]$/i.test(c) ? c.toLowerCase() : undefined
}
// A key as a command's Cmd.key (main.tsx): an upper-case letter means ⇧; ⌘⇧/ is "?", its own command.
export function keyOf(e: { key: string; code: string; shiftKey: boolean }) {
  const k = keyChar(e)
  if ((k === '/' || k === '?') && e.shiftKey) return '?'
  return k.length === 1 ? (e.shiftKey ? k.toUpperCase() : k.toLowerCase()) : k
}

// The shortcut modifier: ⌘ on a Mac, where Ctrl keeps its emacs and terminal meaning; elsewhere Ctrl outside a
// terminal (Ctrl in one belongs to it) or the Super key.
export const isMod = (e: Mods, mac: boolean, inTerm: boolean) => e.metaKey || (!mac && e.ctrlKey && !inTerm)
// ⌘Enter or Ctrl+Enter, on any system: sends a form.
export const modEnter = (e: Pick<Mods, 'key' | 'metaKey' | 'ctrlKey'>) => e.key === 'Enter' && (e.metaKey || e.ctrlKey)
export const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
export const [MOD, SHIFT, ALT] = MAC ? ['⌘', '⇧', '⌥'] : ['Ctrl+', 'Shift+', 'Alt+']
// A Cmd.key as shown: an upper-case letter means ⇧.
export const kbd = (k?: string) =>
  k
  && `${MOD}${k === 'Backspace' ? '⌫' : k === '?' ? `${SHIFT}/` : /^[A-Z]$/.test(k) ? `${SHIFT}${k}` : k.toUpperCase()}`

// What a key does on the terminals' page: ⌘ on a Mac; elsewhere Ctrl+Shift, as Ctrl alone is the program's.
export type SpaceKey =
  | { k: 'split'; dir: 'row' | 'col' }
  | { k: 'tab' | 'close' | 'zoom' }
  | { k: 'toward' | 'swap'; side: 'left' | 'right' | 'top' | 'bottom' }
  | { k: 'step'; by: 1 | -1 }
const SIDE: Record<string, 'left' | 'right' | 'top' | 'bottom'> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'top',
  ArrowDown: 'bottom',
}
export function spaceKey(e: Mods & { code: string; shiftKey: boolean }, mac: boolean): SpaceKey | undefined {
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || !e.shiftKey || e.metaKey) return
  const side = SIDE[e.key]
  if (side) {
    if (mac && !e.altKey) return
    return { k: (mac ? e.shiftKey : e.altKey) ? 'swap' : 'toward', side }
  }
  if (e.altKey) return
  if (e.code === 'BracketLeft' || e.code === 'BracketRight')
    return e.shiftKey ? { k: 'step', by: e.code === 'BracketLeft' ? -1 : 1 } : undefined
  if (e.key === 'Enter') return e.shiftKey ? { k: 'zoom' } : undefined
  const c = keyChar(e)
  if (c === 'd') return { k: 'split', dir: mac && e.shiftKey ? 'col' : 'row' }
  if (c === 'e' && !mac) return { k: 'split', dir: 'col' }
  if (mac && e.shiftKey) return
  return c === 't' ? { k: 'tab' } : c === 'w' ? { k: 'close' } : undefined
}

// What a bare key answers for a pending approval: y allow, n deny, s deny and stop, a opens "Always", ⇧N never (only
// where the request says what always grants). Never while a text field has focus (the composer too), never with
// another modifier.
export function approvalKey(
  e: Mods & { code: string; shiftKey?: boolean },
  editable: boolean,
  always: boolean,
): 'allow' | 'deny' | 'stop' | 'askAlways' | 'never' | null {
  if (editable || e.metaKey || e.ctrlKey || e.altKey) return null
  const k = letter(e)
  if (k === ANSWER_KEY.deny && e.shiftKey) return always ? 'never' : null
  return k === ANSWER_KEY.allow
    ? 'allow'
    : k === ANSWER_KEY.deny
      ? 'deny'
      : k === ANSWER_KEY.stop
        ? 'stop'
        : k === ANSWER_KEY.always
          ? 'askAlways'
          : null
}

// An IME is mid-composition: WebKit can deliver the confirming Enter with isComposing false but keyCode 229
// (https://bugs.webkit.org/show_bug.cgi?id=324380#c2), so both count. Such a key belongs to the IME.
export const imeKey = (e: { isComposing: boolean; keyCode: number }) => e.isComposing || e.keyCode === 229
