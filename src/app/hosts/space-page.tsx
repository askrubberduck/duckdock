/** @jsxImportSource react */
// A space's page: its terminals in groups (layout/split.tsx), each group its tabs over the one it shows. A phone has one
// group of all of them. Every terminal opened stays mounted while its host lists it, on whatever page.
import { type HTMLAttributes, type ReactNode, useEffect, useRef } from 'react'

import { type Group, groupOf, isGroup, type Layout, panesOf } from '../../client/layout.ts'
import { termRuns } from '../../client/look.ts'
import { shellHost } from '../../client/spaces.ts'
import { t } from '../../i18n/index.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import { termMenu } from '../items/spaces.ts'
import { dragTab, Drop, dropMark, PaneHosts, rowDrop, Slot, SplitView } from '../layout/split.tsx'
import type { MenuOn } from '../overlay.ts'
import { termPane } from '../panes/registry.tsx'
import { Rename } from '../sidebar/row.tsx'
import { TermLabel } from '../term/calls.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { Boundary, Empty, IconButton, Tab, Tabs } from '../ui/ui.tsx'

export function SpacePage({ m, nav, phone, menuOn }: { m: Spaces; nav?: ReactNode; phone: boolean; menuOn: MenuOn }) {
  const { row, on, acts, drag, opened } = m
  const tree: Layout | undefined =
    row && (phone ? { panes: panesOf(row.tree), active: on! } : (m.zoomed && groupOf(row.tree, on!)) || row.tree)
  const quick = m.quick?.pane
  const seen = phone && on ? [on] : m.shown
  for (const p of row ? seen : []) if (m.term(p)) opened.add(p)
  if (quick && m.term(quick)) opened.add(quick)
  const live = new Set([...m.rows.flatMap((r) => panesOf(r.tree)), quick])
  for (const p of opened) if (!live.has(p)) opened.delete(p)

  // Each terminal that comes into view takes the focus as it does; the picked one has the last word.
  const page = useRef<HTMLElement>(null)
  useEffect(() => {
    const group = row && page.current?.querySelector('.pane-group[data-on]')
    if (!group) return
    group.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus()
    group.querySelector('.tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    group.querySelector('.tabs')?.scrollTo({ top: 0 }) // the underline's pixel
  }, [on, seen.join()])

  const menu = (pane: string) => termMenu({ ...m, phone }, { ...acts, setRenaming: m.setRenaming }, pane)
  const tab = (pane: string, g: Group) => {
    if (m.renaming === pane)
      return (
        <Rename
          key={pane}
          value={m.nameOf(pane)}
          label={t('term.rename')}
          done={() => m.setRenaming(null)}
          save={async (v) => acts.rename(pane, v)}
        />
      )
    const x = m.term(pane)
    return (
      <Tab
        key={pane}
        on={g.active === pane}
        onClick={() => acts.open(pane)}
        onDoubleClick={() => m.setRenaming(pane)}
        close={() => acts.close(pane)}
        closeLabel={t('term.end')}
        {...menuOn(() => menu(pane))}
        {...(!phone && dragTab(pane, drag.drag))}
        className={[dropMark(pane, drag.over), x && termRuns(x) && !m.offline(pane) && 'run'].filter(Boolean).join(' ')}
      >
        <TermLabel
          name={m.nameOf(pane)}
          said={m.said(pane)}
        />
        {shellHost(pane) !== m.host && <span className="meta">{shellHost(pane)}</span>}
      </Tab>
    )
  }
  const drops = rowDrop(!!drag.carried, drag.overTab, drag.tab)
  const tabs = (g: Group, o?: HTMLAttributes<HTMLDivElement>) => (
    <Tabs {...o}>
      {g.panes.map((p) => tab(p, g))}
      <IconButton
        icon="plus"
        label={t('dock.newTerm')}
        disabled={m.offline(g.active)}
        onClick={() => acts.tab(g.active)}
      />
    </Tabs>
  )
  const alone = !!tree && isGroup(tree)
  const group = (g: Group) => {
    const picked = !!on && g.panes.includes(on)
    return (
      <div
        className="pane-group"
        data-on={picked || undefined}
      >
        {alone ? (
          tabs(g, { className: 'px-4', ...drops })
        ) : (
          <div
            className={picked ? 'bar' : 'bar chrome'}
            {...drops}
          >
            {tabs(g)}
            <IconButton
              icon="maximize"
              label={t('space.zoom')}
              onClick={() => acts.zoom(g.active)}
            />
          </div>
        )}
        <div className="pane-body">
          <Slot
            keys={g.panes.filter((p) => opened.has(p))}
            className="terms"
            style={{ display: opened.has(g.active) ? 'flex' : 'none' }}
            enter={() => acts.enter(g.active)}
          />
          {!opened.has(g.active) && <Empty>{t('space.noHost', { host: shellHost(g.active) })}</Empty>}
          {drag.carried && (
            <Drop
              ok={(z) => drag.can(g.active, z)}
              drop={(z) => drag.group(g.active, z)}
            />
          )}
        </div>
      </div>
    )
  }
  const body = (pane: string): [string, ReactNode] => {
    const x = m.term(pane)!
    return [
      pane,
      <Boundary
        key={pane}
        close={() => acts.close(pane)}
      >
        {termPane(
          { host: shellHost(pane), n: x.n, dir: x.dir, ended: m.ended(pane) },
          pane === quick ? m.quick!.open : !!row && seen.includes(pane),
          {
            client: m.client,
            d: {
              nameOf: () => m.nameOf(pane),
              rowOf: () => m.term(pane),
              close: () => acts.exit(pane, 0),
              end: () => acts.exit(pane, 1),
              restart: () => void acts.restart(pane),
              seen: m.seen,
            },
          },
        ).render()}
      </Boundary>,
    ]
  }
  const shown = new Set(tree ? panesOf(tree) : [])
  if (quick && m.quick!.open) shown.add(quick)
  return (
    <section
      ref={page}
      className="work"
      hidden={!row}
    >
      <PaneHosts
        bodies={[...opened].map(body)}
        parked={[...opened].filter((p) => !shown.has(p))}
      />
      {row && tree && on && (
        <>
          <header
            className="topbar"
            data-tauri-drag-region
          >
            <div className="hrow gap-2">
              {nav}
              <div className="hrow gap-3 items-baseline">
                <h1 className="title trunc">{m.rowName(row)}</h1>
                <span className="xs muted">{m.hostsOf(row).join(' · ')}</span>
              </div>
            </div>
            <div className="hrow gap-2">
              {m.waiting && (
                <button
                  type="button"
                  className="btn sm warn"
                  onClick={() => acts.show(m.waiting!)}
                >
                  <Icon name="bell" />
                  {t('space.next')}
                </button>
              )}
              <MenuButton
                className="icon-btn"
                label={t('menu.more')}
                items={() => menu(on)}
              >
                <Icon name="more" />
              </MenuButton>
              {!phone && (
                <>
                  {m.zoomed && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => acts.zoom(on)}
                    >
                      {t('space.unzoom')}
                    </button>
                  )}
                  <IconButton
                    icon="columns2"
                    label={t('pane.splitRight')}
                    disabled={m.offline(on)}
                    onClick={() => acts.split(on, 'row')}
                  />
                  <IconButton
                    icon="rows2"
                    label={t('pane.splitDown')}
                    disabled={m.offline(on)}
                    onClick={() => acts.split(on, 'col')}
                  />
                  <IconButton
                    icon="zap"
                    label={t('cmd.quickTerm')}
                    onClick={acts.quick}
                  />
                </>
              )}
            </div>
          </header>
          {isGroup(tree) ? (
            group(tree)
          ) : (
            <SplitView
              l={tree}
              group={group}
              resize={acts.resize}
            />
          )}
        </>
      )}
    </section>
  )
}
