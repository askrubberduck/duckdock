/** @jsxImportSource react */
// The Factory screen's test harness (factory*.test.tsx): its hooks in OpenTUI's test renderer, as work.test, its tree
// read and pressed without a DOM.
import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Menu } from '../ui/menu.tsx'
import { ConfirmDialog } from '../ui/ui.tsx'
import { type Enqueue, Factory } from './factory.tsx'
import { OwnWords } from './foreman.tsx'

// Every element in the tree: it walks every prop of each, not only children (a card's foot, head and aside too).
export function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n))
    (out.push(n as ReactElement<any>),
      Object.values((n as ReactElement<any>).props).forEach((x) => all(x as ReactNode, out)))
  return out
}
export const html = (e: ReactNode) => renderToStaticMarkup(e as ReactElement)
export const label = (e: ReactElement<any>) => [e.props.children].flat()[0]

// The Factory page, settled once.
type O = {
  pre?: Enqueue
  item?: string
  setUp?: (h: string, p?: string) => void
  openChat?: (h: string, s: { id: string }) => void
  openTicket?: (id: string) => void
}
export async function mount(client: never, o: O = {}) {
  let calls = 0 // the page's own, under way
  const { call } = client as { call: (...a: unknown[]) => unknown }
  const counted = async (...a: unknown[]) => {
    calls++
    try {
      return await call(...a)
    } finally {
      calls--
    }
  }
  client = { on: () => () => {}, ...(client as object), call: counted } as never // a test's client without hostd's notifications
  const v: { el: ReactNode; redraw: () => void } = { el: null, redraw: () => {} }
  function Host() {
    const [, bump] = useState(0) // state.hosts is no React state: redraw after changing it
    v.redraw = () => bump((n) => n + 1)
    v.el = Factory({
      client,
      pre: o.pre,
      item: o.item,
      openChat: o.openChat ?? (() => {}),
      openTicket: o.openTicket ?? (() => {}),
      setUp: o.setUp ?? (() => {}),
    })
    return <text>factory</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  // Until the page has its answers: an act's list comes after the act, and a slow machine takes longer than one frame. A
  // call that a test holds is not waited for past the end.
  const settle = () =>
    act(async () => {
      const end = performance.now() + 1000
      do await Bun.sleep(80)
      while (calls && performance.now() < end)
      await s.renderOnce()
    })
  await settle()
  const find = (f: (e: ReactElement<any>) => boolean, scope: ReactNode = v.el) => all(scope).find(f)
  const doing = async (f: () => unknown) => (await act(async () => void (await f())), await settle())
  const need = (k: string) => find((e) => e.props['data-need'] === k)
  return {
    v,
    settle,
    find,
    doing,
    done: () => s.renderer.destroy(),
    need, // a card of what needs the human, by its ticket's key
    row: (k: string) => find((e) => e.props['data-task'] === k),
    needs: () =>
      all(v.el)
        .filter((e) => e.props['data-need'])
        .map((e) => e.props['data-need'] as string),
    press: (text: string, scope: ReactNode = v.el) =>
      doing(() => find((e) => e.type === 'button' && [e.props.children].flat().includes(text), scope)!.props.onClick()),
    // The human's words in the field open there; a refused send stays there.
    say: (text: string, scope: ReactNode = v.el) =>
      doing(() =>
        find((e) => e.type === OwnWords, scope)!
          .props.ask(text)
          .catch(() => {}),
      ),
    // A task's menu (⋯): its items' labels, or the one named picked.
    menu: async (scope: ReactNode, pick?: string) => {
      await doing(() =>
        find((e) => e.props['data-more'], scope)!.props.onClick({
          currentTarget: { getBoundingClientRect: () => ({}) },
        }),
      )
      const menu = find((e) => e.type === Menu)!,
        items: { label: string; act?: () => void }[] = menu.props.items.filter(Boolean)
      await act(async () => menu.props.close()) // as a pick closes it: a portal renders in no server markup
      if (pick) await doing(() => items.find((x) => x.label === pick)!.act!())
      return items.map((x) => x.label)
    },
    // The open confirm answered yes, as its button does: closed, then its act.
    sure: () =>
      doing(() => {
        const d = find((e) => e.type === ConfirmDialog)!
        d.props.close()
        return d.props.act()
      }),
  }
}
export const key = (k: string, mods: object = {}) =>
  act(
    async () =>
      void dispatchEvent(
        Object.assign(new Event('keydown'), { key: k, code: /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : k, ...mods }),
      ),
  )

// A frame later: the renderer drawn once after its async effects ran, inside act.
export const settle = (r: { renderOnce(): Promise<void> }, ms = 20) =>
  act(async () => {
    await Bun.sleep(ms)
    await r.renderOnce()
  })
