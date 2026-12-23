// The scroll of the boxes in an element. A move in the page loses it, and so does a passing change of height: WebKit
// cuts it to the taller box and does not give it back.
export type Offsets = [Element, number, number][]
export const offsetsOf = (h: Element): Offsets =>
  [...h.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft])
export const putBack = (at: Offsets) => {
  for (const [e, top, left] of at) ((e.scrollTop = top), (e.scrollLeft = left))
}
