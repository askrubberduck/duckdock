import { type ReactNode } from 'react'

import { hasChanges } from '../../client/task-folder.ts'
import { t } from '../../i18n/index.ts'
import { VERSION } from '../../protocol.ts'
import { type Acts } from '../acts/acts.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type Keys } from '../hooks/use-keys.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Scripts } from '../hooks/use-scripts.ts'
import { type Scroll } from '../hooks/use-scroll.ts'
import { type footBorder, type Seg, shortVer, width, SEP, cut } from '../keys.ts'
import { Panel } from '../panel/panel.tsx'
import { Tabs } from '../panel/tabs.tsx'
import { C, Click, TextLine } from '../views.tsx'

type FrameViewModel = Pick<
  Nav,
  'at' | 'chats' | 'cur' | 'filter' | 'focus' | 'popRef' | 'tabTo' | 'view' | 'wsCur' | 'wsList'
>
  & Pick<Scripts, 'list'>
  & Pick<Changes, 'files'>
  & Pick<Acts, 'ACT'>
  & Pick<Prompts, 'lift'>
  & Pick<Keys, 'pickRow'>
  & Pick<Scroll, 'frameRef' | 'onEdge' | 'toBottom'> & {
    approval: ReactNode
    body: ReactNode
    composer: ReactNode
    foot: ReturnType<typeof footBorder>
    glow: string
    head: string
    info: string
    line: string
    lines: number
    mainOn: boolean
    mainW: number
    popup: ReactNode
    segs: Seg[]
    sideW: number
    slash: ReactNode
    status: ReactNode
    tabbed: boolean
    title: string
    typed: boolean
    upbox: ReactNode
  }
// The screen: the workspaces panel, the main view in its frame (tabs, composer, its line), the approval and
// status lines, the popup over them; the update's offer at the main view's bottom right.
export function frameView(m: FrameViewModel) {
  const {
    ACT,
    approval,
    at,
    body,
    chats,
    composer,
    cur,
    files,
    filter,
    focus,
    foot,
    frameRef,
    glow,
    head,
    info,
    lift,
    line,
    lines,
    list,
    mainOn,
    mainW,
    onEdge,
    pickRow,
    popRef,
    popup,
    segs,
    sideW,
    slash,
    status,
    tabTo,
    tabbed,
    title,
    toBottom,
    typed,
    upbox,
    view,
    wsCur,
    wsList,
  } = m
  const w = at?.w
  const filterNote = filter ? ` · /${filter.q}` : ''
  // The tabs after the chats': changes with its file count (git only), scripts with ✕ when one failed (setup too), ● while one runs.
  const failed = w?.setup?.state === 'failed' || !!list?.some((s) => s.code != null && s.code !== 0)
  // A bot's conversation has none.
  const extra = cur?.session.talk
    ? []
    : [
        ...(at && hasChanges(at.p, w)
          ? [
              {
                on: view === 'changes',
                label: t('tui.p.changes'),
                note: files?.length ? String(files.length) : undefined,
                click: () => popRef.current || ACT.changesTab!(),
              },
            ]
          : []),
        {
          on: view === 'scripts',
          label: t('tui.p.scripts'),
          note: failed ? '✕' : w?.running || list?.some((s) => s.running) ? '●' : undefined,
          noteFg: failed ? C.err : C.dim,
          click: () => popRef.current || ACT.scriptsTab!(),
        },
      ]
  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
    >
      <box
        flexDirection="row"
        flexGrow={1}
      >
        <box
          flexDirection="column"
          width={sideW}
          flexShrink={0}
        >
          <Panel
            title={t('tui.p.ws') + filterNote}
            focused={focus === 'ws'}
            height={Math.max(3, lines - lift - 1)}
            width={sideW}
            rows={wsList}
            sel={wsCur}
            pick={pickRow}
            note={shortVer(VERSION)}
          />
        </box>
        {/* keyed apart: a box reused across the two keeps the other's paddingX */}
        {tabbed && at ? (
          <box
            key="tabbed"
            flexGrow={1}
            flexDirection="column"
          >
            <Tabs
              h={at.h}
              keys={chats}
              open={view === 'chats' ? cur?.key : undefined}
              width={mainW}
              head={head}
              info={info}
              focused={mainOn}
              pick={(k) => popRef.current || tabTo(k)}
              add={cur?.session.talk ? undefined : () => popRef.current || ACT.newChat!()}
              extra={extra}
            />
            <box
              ref={frameRef}
              border={['left', 'right']}
              borderColor={line}
              flexGrow={1}
              flexDirection="column"
              paddingX={1}
              onMouseDown={onEdge}
              onMouseDrag={onEdge}
            >
              {body}
              {upbox}
            </box>
            <box
              flexDirection="row"
              height={1}
              flexShrink={0}
            >
              <text
                fg={line}
                flexShrink={0}
                wrapMode="none"
              >
                {composer ? '├' : '└'}
                <span fg={typed ? glow : line}>{'─'.repeat(foot.fill)}</span>
                {foot.pos && (
                  <span fg={C.dim}>
                    {' '}
                    {foot.pos}
                    {foot.marker ? ' ·' : ' '}
                  </span>
                )}
              </text>
              {foot.marker && (
                <Click click={toBottom}>
                  <text
                    fg={C.text}
                    wrapMode="none"
                  >
                    {' '}
                    {foot.marker}{' '}
                  </text>
                </Click>
              )}
              <text
                fg={line}
                flexShrink={0}
                wrapMode="none"
              >
                ─{composer ? '┤' : '┘'}
              </text>
            </box>
            {composer && (
              <box
                border={['left', 'right']}
                borderColor={line}
                flexShrink={0}
                flexDirection="column"
                paddingX={1}
              >
                {composer}
              </box>
            )}
            {composer && (
              <TextLine fg={line}>
                └
                <span fg={typed ? glow : line}>
                  {'─'.repeat(Math.max(1, mainW - 5 - width(segs.map((x) => x.text).join(SEP))))}
                </span>{' '}
                {segs.flatMap((x, i) => [
                  ...(i
                    ? [
                        <span
                          key={`s${i}`}
                          fg={C.dim}
                        >
                          {SEP}
                        </span>,
                      ]
                    : []),
                  <span
                    key={i}
                    fg={
                      x.level === 'err'
                        ? C.err
                        : x.level === 'warn'
                          ? C.warn
                          : x.level === 'shell'
                            ? C.shell
                            : x.level === 'plan'
                              ? C.plan
                              : x.level === 'accent'
                                ? C.accent
                                : C.dim
                    }
                  >
                    {x.text}
                  </span>,
                ])}{' '}
                <span fg={typed ? glow : line}>─</span>┘
              </TextLine>
            )}
            {slash}
          </box>
        ) : (
          <box
            key="titled"
            border
            borderColor={mainOn ? C.accent : C.dim}
            title={cut(title, mainW - 4)}
            titleColor={mainOn ? C.accentText : C.text}
            flexGrow={1}
            flexDirection="column"
            paddingX={1}
          >
            {body}
            {upbox}
          </box>
        )}
      </box>
      {approval}
      {status}
      {popup}
    </box>
  )
}
