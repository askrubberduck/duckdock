/** @jsxImportSource react */
// The phone layout (DD-50, the design's mobile-*.html): a phone either way up is one column at a time, its four
// screens behind a bottom tab bar (Needs you, Factory, Work, Chats), the main actions in the thumb's reach. style.css's
// phone rules hang off html.phone (phoneDoc), so the stylesheet and the code read the one QUERY. A touch screen that is
// no phone is a tablet (html.tablet): the desktop's columns, its sidebar a drawer below WIDE, the right column a drawer.
import { useSyncExternalStore } from 'react'

import { t } from '../i18n/index.ts'
import { Icon, type IconName } from './ui/icons.tsx'

export const PHONE = 600
export const WIDE = 1024 // a tablet this wide keeps its sidebar; narrower (html.slim), the sidebar is a drawer
// narrow, or a touch screen this short: a phone on its side (844×390) is wider than PHONE
const QUERY = `(max-width: ${PHONE - 1}px), (pointer: coarse) and (max-height: ${PHONE - 1}px)`
const mq = () => globalThis.matchMedia?.(QUERY) // none in tests: the width alone
const coarse = () => globalThis.matchMedia?.('(pointer: coarse)')
const onChange = (f: () => void) => {
  const ms = [mq(), coarse()].filter((m) => !!m)
  if (!ms.length) return (addEventListener('resize', f), () => removeEventListener('resize', f))
  for (const m of ms) m.addEventListener('change', f)
  return () => ms.forEach((m) => m.removeEventListener('change', f))
}
export const isPhone = () => mq()?.matches ?? (globalThis.innerWidth ?? Infinity) < PHONE
// A touch device (phone, tablet) raises the soft keyboard on a focus: the composer takes it only in a new chat, where
// the human is about to type; an open chat, a workspace switch, a closed overlay leave it down.
export const touch = () => coarse()?.matches ?? false // none in tests: a mouse
export const focusOnOpen = (touching: boolean, composing: boolean) => !touching || composing
// Every move of the focus to the composer goes through here.
export const focusComposer = (el: HTMLElement | null, composing: boolean) =>
  void (focusOnOpen(touch(), composing) && el?.focus())
export type Device = 'phone' | 'tablet' | 'desktop'
const device = (): Device => (isPhone() ? 'phone' : touch() ? 'tablet' : 'desktop')
export const useDevice = () => useSyncExternalStore(onChange, device, device) // the third: renderToStaticMarkup (tests)
export const usePhone = () => useDevice() === 'phone'

// Is the soft keyboard up, from the visual viewport's events? It needs a focused editable, and the viewport 100 px below
// the tallest seen at this width, or below innerHeight (iOS 26 standalone shrinks innerHeight with the keyboard too).
// Nothing editable focused: no keyboard, and the tallest is the height now (a window resize, Split View). A width change
// while editing (turned with the keyboard up) keeps the last answer, as the new width's tallest is not known yet: held
// until the blur, or the viewport 100 px over the lowest it was while held (Android's Back), whichever comes first and
// whether the turn's event came before the keyboard's resize or after it. A pinch (zoom) is not the keyboard. Focus
// alone is not it either: a hardware keyboard, Android's Back keep the focus with the keyboard down.
export type KbState = { width: number; tallest: number; low: number; kb: boolean; held: boolean }
export type KbEvent = { width: number; height: number; inner: number; zoom: boolean; editable: boolean }
export const KB0: KbState = { width: 0, tallest: 0, low: 0, kb: false, held: false }
export function kbNext(s: KbState, e: KbEvent): KbState {
  const h = e.height
  if (!e.editable) return { width: e.width, tallest: h, low: h, kb: false, held: false }
  if (e.width !== s.width) return { width: e.width, tallest: h, low: h, kb: s.kb, held: s.kb || s.held }
  if (s.held)
    return h > s.low + 100 ? { ...s, tallest: h, low: h, kb: false, held: false } : { ...s, low: Math.min(s.low, h) }
  if (e.zoom) return { ...s, kb: false }
  const tallest = Math.max(s.tallest, h)
  return { ...s, tallest, kb: h < Math.max(tallest, e.inner) - 100 }
}
const editable = (e: Element | null) =>
  !!e
  && (e.matches('textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=range])')
    || (e as HTMLElement).isContentEditable)
// iOS 26 standalone (WebKit bug 313800) ends the web view a status bar's height above the screen's bottom edge: the home
// bar is in that strip, out of the page's reach, so no bottom inset is due. A browser tab's toolbars shorten the
// viewport too: standalone only. The keyboard's height is no cut. Phones only: an iPad's Split View window has its own
// shape, not the screen's, so its full height is not known from the screen.
export type CutEvent = { standalone: boolean; kb: boolean; width: number; inner: number; screen: [number, number] }
export const cut = (e: CutEvent) => {
  const [a, b] = e.screen,
    full = e.width > e.inner ? Math.min(a, b) : Math.max(a, b)
  return e.standalone && !e.kb && full - e.inner > 20
}
const standalone = () =>
  !!globalThis.matchMedia?.('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true

// The page's state for the stylesheet (main.tsx's effect, the pairing screen's; returns its undo): html.phone or
// html.tablet (and html.slim below WIDE), and on either the visual viewport as --vvh/--vvt (the keyboard shrinks it, not 100dvh) and html.kb while the keyboard is
// up (kbNext); the stylesheet sizes to --vvh only then (iOS 26 standalone's stops short of the screen's bottom edge).
// The document is held at the top: what it scrolled to a focused field stayed scrolled once the keyboard went.
export function phoneDoc(d: Device) {
  const root = document.documentElement,
    vv = globalThis.visualViewport
  root.classList.toggle('phone', d === 'phone')
  root.classList.toggle('tablet', d === 'tablet')
  if (d === 'desktop' || !vv) return () => root.classList.remove('phone', 'tablet')
  let s = KB0
  const on = () => {
    if (globalThis.scrollY) scrollTo(0, 0)
    s = kbNext(s, {
      width: innerWidth,
      height: vv.height,
      inner: innerHeight,
      zoom: vv.scale > 1,
      editable: editable(document.activeElement),
    })
    root.style.setProperty('--vvh', `${vv.height}px`)
    root.style.setProperty('--vvt', `${vv.offsetTop ?? 0}px`)
    root.classList.toggle('kb', s.kb)
    root.classList.toggle(
      'cut',
      d === 'phone'
        && cut({
          standalone: standalone(),
          kb: s.kb,
          width: innerWidth,
          inner: innerHeight,
          screen: [globalThis.screen?.width ?? 0, globalThis.screen?.height ?? 0], // none in tests: no cut
        }),
    )
    root.classList.toggle('slim', d === 'tablet' && innerWidth < WIDE)
  }
  let later: ReturnType<typeof setTimeout> | undefined
  const blur = () => (clearTimeout(later), (later = setTimeout(on))) // focusout: the focus has not moved yet
  on()
  vv.addEventListener('resize', on)
  vv.addEventListener('scroll', on)
  document.addEventListener('focusout', blur)
  return () => {
    vv.removeEventListener('resize', on)
    vv.removeEventListener('scroll', on)
    document.removeEventListener('focusout', blur)
    clearTimeout(later)
    root.style.removeProperty('--vvh')
    root.style.removeProperty('--vvt')
    root.classList.remove('phone', 'tablet', 'slim', 'kb', 'cut')
  }
}

export type PhoneTab = 'factory' | 'work' | 'chats'
const ICON: Record<PhoneTab, IconName> = { factory: 'layers', work: 'listChecks', chats: 'mail' }

// factory: the "factory" lab's tab; needs: what waits for the human there (its YOU strip), in accent.
export function PhoneTabs({
  on,
  go,
  needs,
  factory,
}: {
  on: PhoneTab
  go: (tab: PhoneTab) => void
  needs: number
  factory: boolean
}) {
  const tabs: PhoneTab[] = factory ? ['factory', 'work', 'chats'] : ['work', 'chats']
  return (
    <nav
      className="tabbar"
      aria-label={t('phone.tabs')}
    >
      {tabs.map((x) => (
        <button
          key={x}
          className="ghost"
          aria-current={x === on ? 'page' : undefined}
          onClick={() => go(x)}
        >
          <Icon name={ICON[x]} />
          {t(`phone.tab.${x}`)}
          {x === 'factory' && needs > 0 && <span className="badge solid">{needs}</span>}
        </button>
      ))}
    </nav>
  )
}
