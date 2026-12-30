// How a page scrolls after a finger, in both ways to draw it: by itself (dom.ts) and as pictures (scroll.ts).
export const TELL_MS = 100 // between two words to the host while the finger moves
export const SLOWS = 0.998 // a let go page's speed, each ms, as iOS has it
export const STOPS = 0.02 // px a ms
