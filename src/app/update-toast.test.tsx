import { afterEach, expect, test } from 'bun:test'

import type { ReactElement, ReactNode } from 'react'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { state } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { offer } from '../client/update-offer.ts'
import { setLang } from '../i18n/index.ts'
import type { Session } from '../protocol.ts'
import { links } from './markdown.tsx'
import { updateToast } from './panes/footer.tsx'
import { asRemote } from './tauri.ts'

const chat = (id: string, title: string, status: Session['status']) =>
  ({ id, title, status, createdAt: Date.now() }) as Session
const hosts = (...sessions: Session[]) => [{ name: 'local', connected: true, sessions } as HostState]
const update = { latest: '0.9.3', brew: 'cask' as const }
const had = state.hosts
afterEach(() => {
  Object.assign(offer, { hidden: null, waiting: null })
  state.hosts = had
  asRemote(false)
  setLang('en')
})

// The toast's buttons by their text, to press; links: its <a>'s clicks.
function buttons(n: ReactNode, out: Record<string, () => void> = {}, links: Record<string, () => void> = {}) {
  if (!isValidElement(n)) return out
  const e = n as ReactElement<{ children?: ReactNode; onClick?: (e: unknown) => void; label?: string }>
  const click = e.props.onClick
  if (click)
    (e.type === 'a' ? links : out)[e.props.label ?? renderToStaticMarkup(<>{e.props.children}</>)] = () =>
      click({ preventDefault() {} })
  for (const c of [e.props.children].flat()) buttons(c, out, links)
  return out
}
const render = (installs: string[] = []) => {
  const n = updateToast({ update, current: '0.9.2+abc' }, { selfUpdate: (v, b) => void installs.push(`${v} ${b}`) })
  const follow: Record<string, () => void> = {}
  return { html: n ? renderToStaticMarkup(n) : '', press: buttons(n, {}, follow), follow }
}

test('quiet chats: Update installs now; × hides this version only', () => {
  setLang('ru')
  state.hosts = hosts(chat('a', 'тосты', 'idle'))
  const installs: string[] = []
  let r = render(installs)
  expect(r.html).toContain('Вышла duckdock 0.9.3')
  expect(r.html).toContain('Сейчас 0.9.2.')
  expect(r.html).toContain('href="https://duckdock.dev/changelog#v0.9.3"') // What changed: its notes on the site
  expect(Object.keys(r.press)).toEqual(['Обновить', 'Скрыть до следующей версии'])
  // What changed opens as a chat's link does (Settings › Open links, else asked), not by the webview's _blank
  const opened: string[] = [],
    was = links.open
  links.open = (u, host) => void opened.push(`${u} ${host}`)
  r.follow['Что изменилось ↗']!()
  links.open = was
  expect(opened).toEqual(['https://duckdock.dev/changelog#v0.9.3 local'])
  r.press['Обновить']!()
  expect(installs).toEqual(['0.9.3 cask'])
  render().press['Скрыть до следующей версии']!()
  expect(render().html).toBe('')
  expect(updateToast({ update: { ...update, latest: '0.9.4' } }, { selfUpdate() {} })).not.toBeNull()
})

test('working chats: When they go quiet waits, listing them; Cancel calls it off; Update now installs', () => {
  setLang('ru')
  // a chat waiting on the human is not at work: its question waits again after the update
  state.hosts = hosts(
    chat('a', 'DD-181', 'working'),
    chat('b', 'тосты', 'working'),
    chat('d', 'план', 'needs-approval'),
    chat('c', 'x', 'idle'),
  )
  let r = render()
  expect(r.html).toContain('<b>Работают 2 чата.</b> Подождать, пока чаты закончат ход?')
  expect(Object.keys(r.press)).toEqual(['Когда затихнут', 'Обновить сейчас', 'Скрыть до следующей версии'])
  r.press['Когда затихнут']!()
  r = render()
  expect(r.html).toContain('Обновлю до 0.9.3, когда затихнут чаты')
  // each with its state: its turn so far
  expect(r.html).toContain(
    '<span>DD-181 <span class="dim">· ход 1м</span></span><span>тосты <span class="dim">· ход 1м</span></span>',
  )
  expect(Object.keys(r.press)).toEqual(['Обновить сейчас', 'Отменить'])
  r.press['Отменить']!()
  expect(offer.waiting).toBeNull()
  render().press['Когда затихнут']!()
  const installs: string[] = []
  render(installs).press['Обновить сейчас']!()
  expect(installs).toEqual(['0.9.3 cask'])
})

test('not by brew or a paired device: what to do by hand, no install', () => {
  state.hosts = hosts(chat('a', 'x', 'working'))
  let n = updateToast({ update: { ...update, brew: null } }, { selfUpdate() {} })
  expect(renderToStaticMarkup(n!)).toContain('brew upgrade duckdock')
  expect(Object.keys(buttons(n))).toEqual(['Copy', 'Hide till the next version']) // Copy: the command
  asRemote(true)
  n = updateToast({ update }, { selfUpdate() {} })
  expect(renderToStaticMarkup(n!)).toContain('Update duckdock on the serve machine and restart serve.')
  expect(Object.keys(buttons(n))).toEqual(['Hide till the next version'])
})
