/** @jsxImportSource react */
// The Factory screen's test harness (factory*.test.tsx): its hooks in OpenTUI's test renderer, as work.test, its tree
// read and pressed without a DOM.
import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Inspect, type InspectAct } from './factory-inspect.tsx'
import { Factory, type Enqueue, type FactoryCounts, type FactoryView } from './factory.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'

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
export type V = { el: ReactNode; extra: ReactNode; redraw: () => void }
export async function mount(
  client: never,
  o: {
    fv?: FactoryView
    pre?: Enqueue
    setUp?: (h: string, p: string) => void
    openTicket?: (key: string) => void
    onCounts?: (n: FactoryCounts) => void
    extra?: (v: V) => ReactNode
  } = {},
) {
  client = { on: () => () => {}, ...(client as object) } as never // a test's client without hostd's notifications
  const v: V = { el: null, extra: null, redraw: () => {} }
  let go: (f: FactoryView) => void = () => {}
  function Host() {
    const [fv, setFv] = useState<FactoryView>(o.fv ?? 'line')
    const [, bump] = useState(0) // state.hosts is no React state: redraw after changing it
    ;((go = setFv), (v.redraw = () => bump((n) => n + 1)))
    v.el = Factory({
      client,
      fv,
      go: setFv,
      pre: o.pre,
      close() {},
      openChat() {},
      openTicket: o.openTicket,
      setUp: o.setUp ?? (() => {}),
      onCounts: o.onCounts,
    })
    if (o.extra) v.extra = o.extra(v)
    return <text>factory</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(80)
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
  return {
    v,
    settle,
    find,
    press,
    done: () => s.renderer.destroy(),
    view: async (f: FactoryView) => (await act(async () => go(f)), await settle()),
    pick: async (row: string) => (
      await act(async () => find((e) => e.props['data-row'] === row)!.props.onClick()),
      await settle()
    ),
    card: (k: string) => find((e) => e.props['data-key'] === k),
    // A Line row's menu (right-click): its items' labels, or the one named picked.
    menu: async (k: string, pick?: string) => {
      await act(async () =>
        find((e) => e.props['data-key'] === k)!.props.onContextMenu({ preventDefault() {}, clientX: 0, clientY: 0 }),
      )
      await settle()
      const menu = find((e) => e.type === Menu)!,
        items: { label: string; act?: () => void }[] = menu.props.items.filter(Boolean)
      await act(async () => menu.props.close()) // as a pick closes it: a portal renders in no server markup
      if (pick) (await act(async () => items.find((x) => x.label === pick)!.act!()), await settle())
      return items.map((x) => x.label)
    },
    // The Line's menu (⋯ in its bar): its items, or the one named picked (in a submenu: "project · host › label › …").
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
    // A Line row's inspector, opened by a click on its card: its acts' labels, or the one named run.
    inspAct: async (k: string, pick?: string) => {
      const card = find((e) => e.props['data-key'] === k && e.props['data-lane'])!
      if (!find((e) => e.type === Inspect && e.props.i.key === k))
        (await act(async () => card.props.onClick({ target: {} })), await settle())
      const acts: InspectAct[] = find((e) => e.type === Inspect && e.props.i.key === k)!.props.acts
      if (pick) (await act(async () => void acts.find((x) => x.label === pick)!.act()), await settle())
      return acts.map((x) => x.label)
    },
    stateOf: (k: string) => find((e) => e.props['data-key'] === k)?.props['data-state'],
    log: () => html(find((e) => e.props.className === 'fac-log')!),
  }
}
export const key = (k: string, mods: object = {}) =>
  act(
    async () =>
      void dispatchEvent(
        Object.assign(new Event('keydown'), { key: k, code: /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : k, ...mods }),
      ),
  )
