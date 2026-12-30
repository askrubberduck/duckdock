import { afterEach, expect, test } from 'bun:test'

import type { ReactElement, ReactNode } from 'react'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { offer } from '../client/installs/update-offer.ts'
import { state } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Session } from '../protocol.ts'
import { Toast, updateToast } from './panes/toasts.tsx'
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
})

// The toast's buttons by their text, to press.
function buttons(n: ReactNode, out: Record<string, () => void> = {}) {
  if (!isValidElement(n)) return out
  const e = n as ReactElement<{
    children?: ReactNode
    onClick?: (e: unknown) => void
    label?: string
  }>
  const click = e.props.onClick,
    text = () => e.props.label ?? renderToStaticMarkup(<>{e.props.children}</>)
  if (e.type === Toast) return buttons(Toast(e.props as Parameters<typeof Toast>[0]), out)
  else if (click) out[text()] = () => click({ preventDefault() {} })
  for (const c of [e.props.children].flat()) buttons(c, out)
  return out
}
const render = (installs: string[] = []) => {
  const n = updateToast({ update, current: '0.9.2+abc' }, { selfUpdate: (v, b) => void installs.push(`${v} ${b}`) })
  return { html: n ? renderToStaticMarkup(n) : '', press: buttons(n) }
}

test('quiet chats: Update installs now; × hides this version only', () => {
  state.hosts = hosts(chat('a', 'toasts', 'idle'))
  const installs: string[] = []
  render(installs).press[t('selfUpdate.update')]!()
  expect(installs).toEqual(['0.9.3 cask'])
  render().press[t('selfUpdate.hide')]!()
  expect(render().html).toBe('')
  expect(updateToast({ update: { ...update, latest: '0.9.4' } }, { selfUpdate() {} })).not.toBeNull()
})
