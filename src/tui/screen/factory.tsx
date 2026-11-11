import { useEffect, useState } from 'react'

import { t } from '../../i18n/index.ts'
import { cutCells, factoryLegendLines, frameTitle, legendKeys, termPanel } from '../items/factory-term.ts'
import { type Cell, type Item } from '../items/pop.ts'
import { live, MenuList, menuWindow, segsText, spans } from '../popup.tsx'
import { C, Click, useTick } from '../views.tsx'

// insp: the inspector, a host's panel or the legend (i or enter, H, L) with its border's colour (accent: it waits for
// the human, warn: a hot host) and its keys; host: a host's panel (narrower).
export type FactoryInsp = { title: string; lines: (w: number) => Cell[][]; tone?: string; hint: string; host?: boolean }
type FactoryScreenModel = {
  cols: number
  lines: number
  q: string
  stopped: boolean
  items: Item[]
  idx: number
  pick: (idx: number) => void
  head: (w: number) => { pre: Cell[]; post: Cell[] } // the prompt and status row (factoryHead)
  band: (w: number) => Cell[] // the andon's row (factoryBand)
  hosts: () => Cell[][] // two lines a host (factoryHosts)
  line: (narrow: boolean) => Cell[][] // the line box's lines under the hosts (factoryLine)
  log: (w: number, n: number) => Cell[][] // the log box's last n rows, each cut to w (factoryLog)
  insp: FactoryInsp | null // a panel centred over the screen
  hostNames: string[] // the hosts' (factoryHosts' order, two lines each)
  openHost: (h: string) => unknown // a host's row clicked in the line box: its panel
}

// The duck's cursor: it alone blinks, on its own timer.
const BLINK_MS = 530
// Lines redrawn on the shared tick while one of them still moves (a log line typing in).
function Lines({ ls }: { ls: Cell[][] }) {
  useTick(ls.some((l) => live(l)))
  return <>{ls.map((l, n) => segsText(l, '', n))}</>
}
function Cursor() {
  const [on, set] = useState(true)
  useEffect(() => {
    const id = setInterval(() => set((x) => !x), BLINK_MS)
    return () => clearInterval(id)
  }, [])
  return (
    <span fg={C.accent}>
      <b>{on ? '_' : ' '}</b>
    </span>
  )
}

// its lines that fit n rows, then +N for the rest
export const upTo = (ls: Cell[][], n: number): Cell[][] =>
  ls.length <= n
    ? ls
    : [...ls.slice(0, Math.max(0, n - 1)), [[t('factory.insp.more', { n: ls.length - Math.max(0, n - 1) }), C.dim]]]

// /factory's Terminal view (100 columns and up), the whole screen in a faint frame (red while the line is stopped): the
// prompt and status row, the andon's row, then the runs. Wide (172+): the runs on the left, a column beside them with
// the line box (the hosts, then the line's ways in and stations), the log and the legend with the keys; narrow: the line
// box on top, the runs, the log at the bottom, the keys on the runs' frame. The runs' frame says where its window is.
export function factoryScreen(m: FactoryScreenModel) {
  const { cols, lines } = m
  const wide = cols >= 172,
    rw = termPanel(cols),
    body = lines - 5 // under the frame's top, the prompt and the band; over its bottom and the TUI's status row
  const all = m.hosts(),
    more = m.line(!wide)
  const logH = wide ? 0 : Math.max(5, Math.min(9, Math.floor(lines * 0.18)))
  // the hosts that fit (narrow: the runs keep 8 rows), then +N for the rest
  const room = wide ? body - more.length - 2 - 8 : body - logH - more.length - 2 - 8,
    fit = all.length <= room ? all.length / 2 : Math.floor(Math.max(0, room - 1) / 2),
    rest = all.length / 2 - fit
  const hosts: Cell[][] = [
    ...all.slice(0, fit * 2),
    ...(rest ? [[[t('factory.term.more', { n: rest }), C.dim] satisfies Cell]] : []),
  ]
  const lineH = hosts.length + more.length + 2
  const runsW = wide ? cols - 5 - rw : cols - 4,
    runsH = wide ? body : body - lineH - logH,
    listH = Math.max(1, runsH - 2)
  const win = menuWindow(m.items, m.idx, listH),
    head = m.head(cols - 4)
  // a box of lines; click: the n-th line's (a host's row opens its panel)
  const box = (
    title: string,
    w: number,
    ls: Cell[][],
    h: number,
    click?: (n: number) => (() => unknown) | undefined,
  ) => (
    <box
      border
      borderColor={C.faint}
      title={frameTitle(title, '', w)}
      titleColor={C.dim}
      flexDirection="column"
      flexShrink={0}
      height={h}
    >
      {ls.slice(0, Math.max(0, h - 2)).map((l, n) => {
        const go = click?.(n)
        return go ? (
          <Click
            key={n}
            flexDirection="column"
            click={go}
          >
            {segsText(cutCells(l, w - 2))}
          </Click>
        ) : (
          segsText(cutCells(l, w - 2), '', n)
        )
      })}
    </box>
  )
  const lineBox = box(
    wide ? t('factory.term.line') : t('factory.term.hosts'),
    wide ? rw : cols - 4,
    [...hosts, ...more],
    lineH,
    (n) => {
      const h = n < fit * 2 ? m.hostNames[Math.floor(n / 2)] : undefined
      return h ? () => m.openHost(h) : undefined
    },
  )
  const logBox = (h: number, w: number) =>
    h > 2 && (
      <box
        border
        borderColor={C.faint}
        title={frameTitle(t('factory.term.log'), t('factory.term.logWhat'), w)}
        titleColor={C.dim}
        flexDirection="column"
        flexShrink={0}
        height={h}
      >
        <Lines ls={m.log(w - 2, h - 2)} />
      </box>
    )
  const runs = (
    <box
      border
      borderColor={C.faint}
      title={frameTitle(
        t(wide ? 'factory.term.runsWide' : 'factory.term.runs'),
        wide ? t('factory.term.lanes') : t('tui.factoryKeys').split(/ {2,}/).join(' · '),
        runsW,
      )}
      titleColor={C.dim}
      {...(win.of > listH && {
        bottomTitle: ` ${t('factory.term.pos', { from: win.from, to: win.to, of: win.of })} `,
        bottomTitleAlignment: 'right' as const,
      })}
      flexDirection="column"
      flexGrow={1}
      height={runsH}
    >
      <MenuList
        q={m.q}
        items={m.items}
        idx={m.idx}
        height={listH}
        noFilter
        pick={m.pick}
      />
    </box>
  )
  // wide: the line box, the log, the legend (its marks that fit over the keys)
  const legendH = Math.max(0, Math.min(Math.max(15, Math.min(38, lines - 25)), body - lineH - 3)),
    keys = legendKeys(rw - 2),
    marks = factoryLegendLines(rw - 2, false).slice(0, Math.max(0, legendH - 2 - keys.length))
  // the inspector (min(124, W−8) wide), a host's panel (min(84, W−4)), the legend: centred over the screen on the
  // panel's ground, its keys under it, esc on its title's right
  const panel =
    m.insp
    && (() => {
      const pw = Math.max(20, m.insp.host ? Math.min(84, cols - 4) : Math.min(124, cols - 8)),
        ls = m.insp.lines(pw - 4),
        ph = Math.max(5, Math.min(lines - 4, ls.length + 5))
      return (
        <box
          position="absolute"
          left={Math.floor((cols - pw) / 2)}
          top={Math.max(2, Math.floor((lines - ph) / 2))}
          width={pw}
          height={ph}
          zIndex={11}
          border
          borderColor={m.insp.tone ?? C.dim}
          title={frameTitle(m.insp.title, 'esc', pw)}
          titleColor={C.text}
          bottomTitle={` ${m.insp.hint} `}
          backgroundColor={C.panel}
          flexDirection="column"
          paddingLeft={1}
          paddingRight={1}
          paddingTop={1}
        >
          {upTo(ls, ph - 3).map((l, n) => segsText(cutCells(l, pw - 4), '', n))}
        </box>
      )
    })()
  const side = !wide ? null : (
    <box
      flexDirection="column"
      flexShrink={0}
      width={rw}
      marginLeft={1}
    >
      {lineBox}
      {logBox(body - lineH - legendH, rw)}
      {legendH > 2 && box(t('factory.term.legend'), rw, [...marks, ...keys], legendH)}
    </box>
  )
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={cols}
      height={lines - 1}
      zIndex={10}
      border
      borderColor={m.stopped ? C.err : C.faint}
      title={frameTitle(
        t('factory.term.frame'),
        t('factory.term.scope', { n: cols, w: t(wide ? 'factory.term.wide' : 'factory.term.narrow') }),
        cols,
      )}
      titleColor={m.stopped ? C.err : C.dim}
      backgroundColor={C.bg}
      flexDirection="column"
    >
      <text
        height={1}
        flexShrink={0}
        wrapMode="none"
      >
        {' '}
        {spans(head.pre)}
        <Cursor />
        {spans(head.post)}
      </text>
      {segsText(m.band(cols - 2))}
      <box
        flexDirection={wide ? 'row' : 'column'}
        flexGrow={1}
        paddingLeft={1}
        paddingRight={1}
      >
        {!wide && lineBox}
        {runs}
        {side}
        {!wide && logBox(logH, cols - 4)}
      </box>
      {panel}
    </box>
  )
}
