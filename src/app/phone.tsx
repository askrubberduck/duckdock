/** @jsxImportSource react */
// The phone layout (DD-50, the design's mobile-*.html): a phone either way up is one column at a time, its four
// screens behind a bottom tab bar (Needs you, Factory, Work, Chats), the main actions in the thumb's reach. style.css's
// phone rules hang off html.phone (phoneDoc), so the stylesheet and the code read the one QUERY.
import { useSyncExternalStore } from 'react'

import { t } from '../i18n/index.ts'
import { Icon, type IconName } from './ui/icons.tsx'

export const PHONE = 600
// narrow, or a touch screen this short: a phone on its side (844×390) is wider than PHONE
export const QUERY = `(max-width: ${PHONE - 1}px), (pointer: coarse) and (max-height: ${PHONE - 1}px)`
const mq = () => globalThis.matchMedia?.(QUERY) // none in tests: the width alone
const onChange = (f: () => void) => {
  const m = mq()
  if (!m) return (addEventListener('resize', f), () => removeEventListener('resize', f))
  return (m.addEventListener('change', f), () => m.removeEventListener('change', f))
}
export const isPhone = () => mq()?.matches ?? (globalThis.innerWidth ?? Infinity) < PHONE
export const usePhone = () => useSyncExternalStore(onChange, isPhone, isPhone) // the third: renderToStaticMarkup (tests)

// The page's state for the stylesheet (main.tsx's effect, the pairing screen's; returns its undo): html.phone, and on
// a phone the visual viewport as --vvh/--vvt (the keyboard shrinks it, not 100dvh) and html.kb while the keyboard is
// up; the stylesheet sizes to --vvh only then (iOS 26 standalone's stops short of the screen's bottom edge). The keyboard is told by height alone (focus is not it: a hardware keyboard, Android's Back keep the focus):
// below the tallest viewport seen at this width, or below innerHeight. The tallest, since iOS 26 standalone shrinks
// innerHeight with the keyboard too. The document is held at the top: what it scrolled to a focused field stayed
// scrolled once the keyboard went.
export function phoneDoc(phone: boolean) {
  const root = document.documentElement,
    vv = globalThis.visualViewport
  root.classList.toggle('phone', phone)
  if (!phone || !vv) return () => root.classList.remove('phone')
  let width = 0,
    tallest = 0
  const on = () => {
    if (globalThis.scrollY) scrollTo(0, 0)
    const zoom = vv.scale > 1 // a pinch, not the keyboard
    if (innerWidth !== width) ((width = innerWidth), (tallest = 0)) // turned: another height without the keyboard
    if (!zoom) tallest = Math.max(tallest, vv.height)
    root.style.setProperty('--vvh', `${vv.height}px`)
    root.style.setProperty('--vvt', `${vv.offsetTop ?? 0}px`)
    root.classList.toggle('kb', !zoom && vv.height < Math.max(tallest, innerHeight) - 100)
  }
  on()
  vv.addEventListener('resize', on)
  vv.addEventListener('scroll', on)
  return () => {
    vv.removeEventListener('resize', on)
    vv.removeEventListener('scroll', on)
    root.style.removeProperty('--vvh')
    root.style.removeProperty('--vvt')
    root.classList.remove('phone', 'kb')
  }
}

export type PhoneTab = 'needs' | 'factory' | 'work' | 'chats'
const ICON: Record<PhoneTab, IconName> = { needs: 'bell', factory: 'layers', work: 'listChecks', chats: 'mail' }

// factory: the "factory" lab's two tabs; needs: Needs you's count, in accent.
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
  const tabs: PhoneTab[] = factory ? ['needs', 'factory', 'work', 'chats'] : ['work', 'chats']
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
          {x === 'needs' && needs > 0 && <span className="badge solid">{needs}</span>}
        </button>
      ))}
    </nav>
  )
}
