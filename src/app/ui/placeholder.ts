// A placeholder that does not fit ends with «…» in a focused field too. Browsers apply text-overflow (ui.css) only
// while the field has no focus, so the focused field gets a shorter text, and its own back on blur.
const pen = document.createElement('canvas').getContext('2d')!

// text, or its longest start that fits in width with «…»
function cut(text: string, width: number) {
  const fits = (s: string) => pen.measureText(s).width <= width
  if (fits(text)) return text
  const chars = [...text]
  while (chars.length && !fits(chars.join('').trimEnd() + '…')) chars.pop()
  return chars.join('').trimEnd() + '…'
}

export function fitPlaceholders() {
  let undo = () => {}
  const fit = () => {
    undo()
    undo = () => {}
    const el = document.activeElement
    if (!(el instanceof HTMLInputElement) || !el.placeholder) return
    const full = el.placeholder,
      css = getComputedStyle(el)
    pen.font = css.font
    pen.letterSpacing = css.letterSpacing === 'normal' ? '0px' : css.letterSpacing
    const short = cut(full, el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight))
    if (short === full) return
    // a placeholder can be the field's only name for a screen reader: it stays whole
    const named = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || !!el.labels?.length
    if (!named) el.setAttribute('aria-label', full)
    el.placeholder = short
    undo = () => {
      if (!named) el.removeAttribute('aria-label')
      if (el.placeholder === short) el.placeholder = full // else the app gave it another
    }
  }
  document.addEventListener('focusin', fit)
  document.addEventListener('focusout', () => {
    undo()
    undo = () => {}
  })
  addEventListener('resize', fit)
}
