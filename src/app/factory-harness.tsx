/** @jsxImportSource react */
// The Factory screen's test harness (factory*.test.tsx): its hooks in OpenTUI's test renderer, as work.test, its tree
// read and pressed without a DOM.
import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ProjectId } from '../protocol.ts'
import { Factory, type Enqueue, type FactoryView } from './factory.tsx'
import { ForemanPage } from './foreman-page.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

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

// The Factory in a view (go switches it), and what extra renders beside it (the enqueue form); settled once.
type V = { el: ReactNode; extra: ReactNode; redraw: () => void }
export async function mount(
  client: never,
  o: {
    fv?: FactoryView
    pre?: Enqueue
    item?: string
    setUp?: (h: string, p?: string) => void
    openChat?: (h: string, s: { id: string }) => void
    openProject?: (h: string, id: ProjectId) => void
    openTicket?: (key: string) => void
    boss?: string
    toForeman?: (host: string, k: string) => void
    extra?: (v: V) => ReactNode
  } = {},
) {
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
  const v: V = { el: null, extra: null, redraw: () => {} }
  let go: (f: FactoryView) => void = () => {}
  function Host() {
    const [fv, setFv] = useState<FactoryView>(o.fv ?? 'floor')
    const [, bump] = useState(0) // state.hosts is no React state: redraw after changing it
    ;((go = setFv), (v.redraw = () => bump((n) => n + 1)))
    v.el = Factory({
      client,
      fv,
      boss: o.boss,
      go: setFv,
      toForeman: o.toForeman ?? (() => {}),
      pre: o.pre,
      item: o.item,
      close() {},
      openChat: o.openChat ?? (() => {}),
      openTicket: o.openTicket,
      setUp: o.setUp ?? (() => {}),
      openProject: o.openProject ?? (() => {}),
    })
    if (o.extra) v.extra = o.extra(v)
    const page = o.boss && all(v.el).find((e) => e.type === ForemanPage)
    return page ? <Page p={page.props} /> : <text>factory</text>
  }
  // The foreman's page under the Factory, its hooks run: its tree is the one read and pressed.
  function Page({ p }: { p: Parameters<typeof ForemanPage>[0] }) {
    v.el = ForemanPage(p)
    return <text>foreman</text>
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
  const press = async (text: string, scope: ReactNode = v.el) => (
    await act(async () =>
      find((e) => e.type === 'button' && [e.props.children].flat().includes(text), scope)!.props.onClick(),
    ),
    await settle()
  )
  // The YOU strip opened past its first entries (its +N), once.
  const expand = async () => {
    const more = find((e) => e.props['data-you-more'])
    if (more && !more.props['aria-expanded']) (await act(async () => more.props.onClick()), await settle())
  }
  // Its ticket card opened (a click on its chip, card or strip entry).
  const open = async (k: string) => {
    await expand()
    const el =
      find((e) => e.props['data-key'] === k && !!e.props['data-tok']) ?? find((e) => e.props['data-you'] === k)!
    const btn = el.props.onClick ? el : all(el.props.children).find((e) => e.type === 'button')!
    await act(async () => btn.props.onClick())
    await settle()
  }
  return {
    v,
    settle,
    find,
    press,
    done: () => s.renderer.destroy(),
    view: async (f: FactoryView) => (await act(async () => go(f)), await settle()),
    // A ticket's chip (the Floor) or card (the Board), and its state.
    card: (k: string) => find((e) => e.props['data-key'] === k && !!e.props['data-tok']),
    stateOf: (k: string) => find((e) => e.props['data-key'] === k && !!e.props['data-tok'])?.props['data-state'],
    // Its ticket card opened (a click on its chip, card or strip entry); the card open now, its markup.
    open,
    drawer: () => find((e) => e.props.className === 'inspector ff-drawer'),
    // The YOU strip, opened: its entries' keys, or the one named's button pressed.
    you: async (k?: string) => {
      await expand()
      if (k) {
        const go = all(find((e) => e.props['data-you'] === k)).find((e) => e.props.className === 'btn accent sm')!
        await act(async () => go.props.onClick())
        await settle()
      }
      return all(v.el)
        .filter((e) => e.props['data-you'])
        .map((e) => e.props['data-you'] as string)
    },
    // The open confirm (Kill, Drop, Stop) answered yes, as its button does: closed, then its act.
    sure: async () => {
      const d = find((e) => e.type === ConfirmDialog)!
      await act(async () => (d.props.close(), d.props.act()))
      await settle()
    },
    // A ticket's menu (right-click on its chip or card): its items' labels, or the one named picked.
    menu: async (k: string, pick?: string) => {
      const el = find((e) => e.props['data-key'] === k && !!e.props['data-tok'])!,
        on = el.props.onContextMenu ? el : all(el.props.children).find((e) => e.props.onContextMenu)!
      await act(async () => on.props.onContextMenu({ preventDefault() {}, clientX: 0, clientY: 0 }))
      await settle()
      const menu = find((e) => e.type === Menu)!,
        items: { label: string; act?: () => void }[] = menu.props.items.filter(Boolean)
      await act(async () => menu.props.close()) // as a pick closes it: a portal renders in no server markup
      if (pick) (await act(async () => items.find((x) => x.label === pick)!.act!()), await settle())
      return items.map((x) => x.label)
    },
    // The Factory's menu (⋯ in its bar): its items, or the one named picked (in a submenu: "project · host › label › …").
    lineMenu: async (pick?: string) => {
      await act(async () =>
        find((e) => e.props['data-line-menu'])!.props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } }),
      )
      await settle()
      const menu = find((e) => e.type === Menu)!,
        items: MenuItems = menu.props.items
      await act(async () => menu.props.close())
      if (pick) {
        const it = pick
          .split(' › ')
          .reduce<MenuItems[number]>((at, l) => (at?.sub ?? items).find((x) => x?.label === l)!, null)
        await act(async () => it!.act!())
        await settle()
      }
      return items
    },
    // The bar's Pause (Resume once all halt): its label, pressed.
    pause: async () => {
      const b = find((e) => e.props['data-pause'])!
      await act(async () => b.props.onClick())
      await settle()
      return b.props.children as string
    },
    // A ticket card's acts (opened first): their labels, or the one named run.
    acts: async (k: string, pick?: string) => {
      if (find((e) => e.props.className === 'inspector ff-drawer')?.props['data-card'] !== k) await open(k)
      const acts = all(find((e) => e.props['data-acts'])).filter((e) => e.type === 'button')
      if (pick) (await act(async () => void acts.find((x) => label(x) === pick)!.props.onClick()), await settle())
      return acts.map(label)
    },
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
