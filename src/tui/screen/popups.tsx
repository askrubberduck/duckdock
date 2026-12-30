import { type SyntaxStyle } from '@opentui/core'
import { type ReactNode } from 'react'

import { canSteerQueued } from '../../agents.ts'
import { humanIn, viewTag, who, withTag } from '../../client/board/board.ts'
import { placeOf } from '../../client/chat/handoff.ts'
import { todoCount } from '../../client/chat/steps.ts'
import { answersOf, ANSWER_KEY, planOf, type Answer } from '../../client/chat/tools.ts'
import { lastLines } from '../../client/format.ts'
import { installOf, toolName, logText } from '../../client/installs/installs.ts'
import { agentName } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { GROUP } from '../../client/running.ts'
import { labOn } from '../../client/scope.ts'
import { clock } from '../../client/time.ts'
import { t, type MsgKey } from '../../i18n/index.ts'
import { LineQuestion, Dispute, Verdict, AskBlock } from '../cards.tsx'
import { type Board } from '../hooks/use-board.ts'
import { type Composer } from '../hooks/use-composer.ts'
import { type ChatForm } from '../hooks/use-form.tsx'
import { type Keys } from '../hooks/use-keys.ts'
import { type Loadout } from '../hooks/use-loadout.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Running } from '../hooks/use-running.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { type WsOps } from '../hooks/use-ws-ops.ts'
import {
  BOARD_WIDE,
  boardFeedW,
  boardList,
  boardOf,
  boardTabs,
  projectFg,
  shownKey,
  channelHead,
  filterOf,
  LIST_W,
  sessionsOf,
} from '../items/board.ts'
import { legendLines } from '../items/factory.ts'
import { ADD_MODES, NEW_WS_SRC, type Pop, type Item, type Cell } from '../items/pop.ts'
import { talkLines } from '../items/talk.ts'
import { width, selAt, windowStart, cut, fit } from '../keys.ts'
import { findProject, parentOf, scrolls, SLASH_MAX } from '../nav.ts'
import { Popup, MenuList, Form, segsText } from '../popup.tsx'
import { laneLines, optionLine } from '../ticket-page.ts'
import { C, Click, Elapsed, TextLine } from '../views.tsx'
import { factoryScreen } from './factory.tsx'

type Menu = Extract<Pop, { k: 'menu' }>
type PopupViewModel = Pick<Loadout, 'modelTarget' | 'slotLabel'>
  & Pick<Nav, 'ctx' | 'cur' | 'docRef' | 'pop' | 'setPop'>
  & Pick<WsOps, 'prView'>
  & Pick<Keys, 'press'>
  & Pick<Running, 'ended' | 'head' | 'task' | 'taskIdx' | 'taskKey' | 'taskOut' | 'taskRows'>
  & Pick<Prompts, 'apReq' | 'pendList'>
  & Pick<ChatForm, 'formFields' | 'formPrompt' | 'submitForm'>
  & Pick<Slash, 'slashList' | 'mentionList'>
  & Pick<Composer, 'slashErr'>
  & Pick<Board, 'posts' | 'items' | 'views' | 'target' | 'channels'> & {
    cols: number
    lines: number
    mainW: number // the composer's: /tasks is as wide
    menuItems: (m: Menu) => Item[]
    facScreen: (p: Menu) => { rows: Cell[][]; stopped: boolean } // /factory's (items/factory.ts)
    facMetrics: () => Cell[][] // /factory's m (items/factory-metrics.ts)
    slashRows: (max: number, w: number) => ReactNode
    syntax: SyntaxStyle
  }
// A menu's title and its keys where the kind alone names them; popupView names the rest
const MENU_TITLE: Partial<Record<Menu['kind'], MsgKey>> = {
  palette: 'tui.paletteTitle',
  findings: 'review.findingsTitle',
  tickets: 'tui.ticketsTitle',
  factory: 'factory.title',
  labs: 'labs.title',
  acpCatalog: 'acp.add',
  prefs: 'settings.title',
  accounts: 'accounts.title',
  devices: 'settings.page.remote',
}
const MENU_KEYS: Partial<Record<Menu['kind'], MsgKey>> = {
  help: 'tui.helpKeys',
  subs: 'tui.subsKeys',
  tickets: 'tui.ticketKeys',
  facSettings: 'factorySettings.tui.keys',
  archive: 'tui.archive.keys',
  terms: 'tui.terms.keys',
  automations: 'tui.auto.keys',
  permissions: 'tui.perm.keys',
  statusline: 'statusline.keys',
  box: 'tui.boxKeys',
  prefs: 'prefs.keys',
  kits: 'tui.kits.keys',
  kitEdit: 'tui.kits.editKeys',
  kitSec: 'tui.kits.secKeys',
  kitPick: 'tui.kits.pickKeys',
  env: 'tui.env.keys',
  todos: 'tui.todosKeys',
}

// The open popup: a menu, the tasks, a rename, a choice (with its doc, card or question) or the form; and its keys.
// Each answer's word on the approvals popup's line (always: the prompt's own words, a choice or a rule)
const AP_WORD = {
  allow: 'tui.ap.allow',
  deny: 'tui.ap.deny',
  stop: 'tui.ap.denyStop',
  never: 'tui.ap.never',
} as const satisfies Record<Exclude<Answer, 'always'>, MsgKey>

// /tasks' glyph of a running row by kind
const GLYPH = { bash: '⧗', script: '▶' } as const

export function popupView(m: PopupViewModel) {
  const {
    apReq,
    cols,
    ctx,
    cur,
    docRef,
    ended,
    facScreen,
    facMetrics,
    formFields,
    formPrompt,
    lines,
    mainW,
    menuItems,
    modelTarget,
    pendList,
    pop,
    posts,
    prView,
    press,
    setPop,
    slashErr,
    slashList,
    mentionList,
    head,
    slashRows,
    slotLabel,
    submitForm,
    syntax,
    task,
    taskKey,
    taskOut,
    taskIdx,
    taskRows,
  } = m
  const popRows = (text: string) =>
    3 + text.split('\n').reduce((n, l) => n + Math.ceil(width(l) / Math.max(1, Math.min(cols - 4, 72) - 2)), 0) // a 72-wide confirm's, by line
  let popup: ReactNode = null
  let keysHint: string | null = null
  const logOf = (key: string) => {
    const x = installOf(key)
    return x && t(x.up ? 'update.logTitle' : 'install.logTitle', { tool: toolName(x.tool), host: x.host })
  }
  const projectName = (p: Menu) => findProject(p.host!, p.project!)?.name ?? ''
  const popName = (p: Pop): string => {
    if (p.k === 'log') return logOf(p.key) ?? ''
    if (p.k !== 'menu')
      return p.k === 'rename'
        ? p.text
        : p.k === 'tasks'
          ? [t('tasks.title'), head].filter(Boolean).join(' · ')
          : p.k === 'form'
            ? t(p.kit ? 'kits.agentTitle' : p.kind === 'new' ? 'tui.newSession' : 'tui.importSession')
            : p.k === 'choose' && p.title
              ? p.title
              : t('tui.confirm')
    if (p.title) return p.title
    switch (p.kind) {
      case 'help':
        return t('tui.helpTitle', { panel: ctx === 'chats' ? t('tui.chatView') : t(`tui.p.${ctx}`) })
      case 'models': {
        const tg = modelTarget(p.back)
        return `${t('models.model')} · ${tg ? `${agentName(tg.slot.agent)} · ${slotLabel(tg.host, tg.slot, tg.project)}` : ''}`
      }
      case 'add':
        return `${t('modal.addProject')} · ${ADD_MODES.map((x) => (x === (p.mode ?? 'folder') ? `[${t(`tui.add.mode.${x}`)}]` : t(`tui.add.mode.${x}`))).join(' ')}`
      case 'checks':
        return `${t('pr.checks')} · #${prView?.n}`
      case 'host':
        return t('tui.hostTitle', { host: p.host! })
      case 'usage':
        return cur ? t('tui.usageTitle', { agent: agentName(cur.session.agent), host: cur.host.name }) : t('tui.k.log')
      case 'todos': {
        const todos = cur?.session.todos
        return `${t('todos.title')}${todos?.length ? ` ${todoCount(todos).done}/${todos.length}` : ''}`
      }
      case 'queue':
        return `${t('queue.title')}${cur?.session.queue?.length ? ` (${cur.session.queue.length})` : ''}`
      case 'trust':
        return `${t('factorySettings.project')} · ${projectName(p)}`
      case 'newWs':
        return `${t('modal.newWs', { name: projectName(p) })} · ${NEW_WS_SRC.map((s) =>
          s === (p.src ?? 'branch') ? `[${t(`modal.src.${s}`)}]` : t(`modal.src.${s}`),
        ).join(' ')}`
      case 'board':
        return t('tui.boardTitle', { project: p.all ? t('board.allProjects') : projectName(p) })
      case 'facSettings':
        return `${t('factorySettings.open')} · ${p.host}`
      case 'turns':
        return t(
          p.how === 'review'
            ? 'review.turn'
            : p.how === 'reset'
              ? 'fork.reset'
              : p.how === 'sub'
                ? 'sub.here'
                : p.how === 'handoff'
                  ? 'ap.handoffPlan'
                  : placeOf(p.how ?? 'chat').cmd,
        )
      default:
        return t(MENU_TITLE[p.kind] ?? 'tui.k.log')
    }
  }
  const menuKeys = (p: Menu, items: Item[]): string => {
    switch (p.kind) {
      case 'add':
        return t(p.mode === 'clone' ? 'tui.add.cloneKeys' : p.mode === 'new' ? 'tui.add.newKeys' : 'tui.addKeys')
      case 'newWs':
        return t(p.src === 'ticket' ? 'tui.newWsTicketKeys' : 'tui.newWsPickKeys')
      case 'board':
        return t(p.all ? 'tui.boardAllKeys' : 'tui.boardKeys')
      case 'factory':
        return t(
          p.legend
            ? 'factory.legend.keys'
            : p.metrics
              ? 'factory.met.keys'
              : p.boss
                ? 'tui.foremanKeys'
                : 'tui.factoryKeys',
        )
      case 'groups':
        if (p.folder) return t('tui.folders.keys')
        if (p.group) return t('tui.folders.groupKeys')
        return `${items.some((x) => x.run) ? t('tui.groups.open') : ''}${t('tui.groups.keys')}`
      case 'helpers':
        return t(p.helper ? 'tui.helper.foot' : labOn('bots') ? 'tui.helper.keys' : 'tui.foremen.keys')
      case 'queue': {
        const base = t(cur && !canSteerQueued(cur.session) ? 'queue.tuiKeysNoSteer' : 'queue.tuiKeys')
        const extra = [
          (cur?.session.queue?.length ?? 0) > 1 && t('queue.tuiMove'),
          cur?.session.queuePaused && t('queue.tuiResume'),
          ((cur?.session.queue?.length ?? 0) > 1 || cur?.session.queuePaused) && t('queue.tuiClear'),
        ]
          .filter(Boolean)
          .join('  ')
        return extra ? `${base}  ${extra}` : base
      }
      default:
        return t(MENU_KEYS[p.kind] ?? 'tui.menuKeys')
    }
  }
  // A nested popup's title: its path, "palette › host · local" (Popup cuts it from the left).
  const trail = (p: Pop | undefined): string =>
    p ? `${trail(parentOf(p))}${p.k === 'menu' && p.kind === 'palette' ? t('tui.palette') : popName(p)} › ` : ''
  const popTitle = (p: Pop) => trail(parentOf(p)) + popName(p)
  if (pop?.k === 'menu') {
    const items = menuItems(pop)
    const fac = pop.kind === 'factory'
    const board = boardOf(pop) === pop,
      to = board ? posts.find((x) => x.id === pop.reply) : undefined,
      more = board ? +!!to : 0 // the board's reply line under the posts
    const h = board
      ? lines - 2
      : Math.min(
          lines - 2,
          Math.max(
            items.reduce((n, x) => n + (x.lines?.length ?? 1), 0),
            1,
          )
            + 4
            + more,
        )
    const title = popTitle(pop)
    keysHint = menuKeys(pop, items)
    const pick = (idx: number) =>
      items[idx]?.head || (setPop({ ...pop, idx, sel: items[idx]?.id }), board || press('return')) // a post: selected; a heading: nothing
    // The board (B): its list of views beside the feed on a wide terminal, a line of tabs over it on a narrow one; the
    // view's head; the posts; the reply's line and the prompt.
    const boardBody = (b: typeof pop) => {
      const f = filterOf(b),
        wide = cols >= BOARD_WIDE,
        feedW = boardFeedW(cols)
      const ch = f.k === 'channel' ? m.channels.find((x) => x.id === f.id) : undefined
      const head = ch ? channelHead(ch, sessionsOf(b.host!)) : null
      const ro = ch && (ch.closed || humanIn(ch) !== 'in')
      const feed = (
        <box
          flexDirection="column"
          flexGrow={1}
        >
          {!wide && segsText(boardTabs(m.views, shownKey(b), !!b.bl, feedW))}
          {head && segsText(head)}
          <MenuList
            q={b.q}
            items={items}
            idx={selAt(b, items)}
            height={h - 4 - more - +!wide - +!!head}
            noFilter
            pick={pick}
          />
          <box flexGrow={1} />
          {to && (
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              {t('board.replying', { who: who(to.author, sessionsOf(b.host!)), at: clock(to.ts) })}
            </text>
          )}
          {ro ? (
            <text
              flexShrink={0}
              wrapMode="none"
              fg={C.dim}
            >
              {t(ch.closed ? 'board.chArchived' : humanIn(ch) === 'called' ? 'tui.chCalled' : 'tui.chReads')}
            </text>
          ) : (
            <text
              flexShrink={0}
              wrapMode="none"
            >
              <span fg={C.accent}>{'❯ '}</span>
              {m.target ? (
                <span fg={projectFg(m.target)}>{`${t('board.to', { project: m.target.name })}› `}</span>
              ) : (
                <span fg={C.dim}>{t('tui.boardPrompt')}</span>
              )}
              {!to && !b.untag && withTag(b.q, viewTag(f)) !== b.q && <span fg={C.accent}>{`${viewTag(f)} `}</span>}
              {!to && b.untag && <span fg={C.dim}>{`${t('tui.boardNoTag')} `}</span>}
              <span fg={C.text}>{b.q}</span>
              <span fg={C.accent}>{'_'}</span>
            </text>
          )}
        </box>
      )
      return wide ? (
        <box
          flexDirection="row"
          flexGrow={1}
        >
          <box
            flexDirection="column"
            width={LIST_W}
            flexShrink={0}
            marginRight={1}
          >
            {boardList(m.views, shownKey(b), !!b.bl, LIST_W).map((l, i) => segsText(l, '', i))}
          </box>
          {feed}
        </box>
      ) : (
        feed
      )
    }
    popup = fac ? (
      factoryScreen({
        cols,
        lines,
        title,
        hint: keysHint,
        ...facScreen(pop),
        ...(pop.legend && { panel: { title: t('factory.legend.title'), lines: legendLines(), w: 72 } }),
        ...(pop.metrics && { panel: { title: t('factory.met.title'), lines: facMetrics(), w: 132 } }),
      })
    ) : (
      <Popup
        title={title}
        cols={cols}
        rows={lines}
        height={h}
        width={board ? cols : pop.kind === 'log' || pop.kind === 'facSettings' ? 100 : 72}
        hint={keysHint}
      >
        {board ? boardBody(pop) : null}
        {!board && (
          <MenuList
            q={pop.q}
            items={items}
            idx={selAt(pop, items)}
            height={h - 4 - more}
            prompt={pop.kind === 'add' ? `${pop.host}:` : '/'}
            pick={pick}
          />
        )}
      </Popup>
    )
  } else if (pop?.k === 'tasks' && cur) {
    // what runs by kind under its group's name, the ended ones' fold, those unfolded; the opened row's command and
    // output tail under it (taskRows: the rows as ↑↓ walks them)
    const w = Math.max(1, mainW - 2),
      room = Math.max(4, w - 13) // less the borders, glyph, time
    const fg = { running: C.dim, completed: C.ok, failed: C.err, stopped: C.dim } as const
    const out = task && taskOut?.for === taskKey ? lastLines(taskOut.text, 10) : ''
    const body: ReactNode[] = []
    let at = 0
    taskRows.forEach((x, idx) => {
      const on = idx === taskIdx
      if (on) at = body.length
      if (x === 'fold') {
        body.push(
          <Click
            key="fold"
            click={() => setPop({ ...pop, at: 'fold', ended: !pop.ended })}
          >
            <TextLine
              fg={C.dim}
              bg={on ? C.selBg : undefined}
            >
              {`${pop.ended ? '▾' : '▸'} ${t('tasks.ended', { n: ended.length })}`}
            </TextLine>
          </Click>,
        )
        return
      }
      const status = x.task?.status ?? 'running',
        prev = taskRows[idx - 1]
      if (status === 'running' && (!prev || prev === 'fold' || prev.kind !== x.kind))
        body.push(
          <TextLine
            key={`g ${x.kind}`}
            fg={C.dim}
          >
            {t(GROUP[x.kind])}
          </TextLine>,
        )
      const label = cut(x.text, room),
        from = x.task?.startedAt ?? x.line?.startedAt
      body.push(
        <Click
          key={x.id}
          click={() => setPop({ ...pop, at: x.id, open: x.task && pop.open !== x.id ? x.id : undefined })}
        >
          <TextLine bg={on ? C.selBg : undefined}>
            <span fg={x.kind === 'script' && status === 'running' ? C.ok : fg[status]}>
              {status === 'running' ? GLYPH[x.kind] : status === 'completed' ? '✓' : '✕'}{' '}
            </span>
            <span fg={status === 'running' ? C.text : C.dim}>{label}</span>
            <span fg={C.dim}>{''.padEnd(room - width(label))}</span>
            <span fg={C.dim}>
              {from === undefined ? (
                ''.padStart(9)
              ) : (
                <Elapsed
                  from={from}
                  to={x.task?.endedAt}
                  pad={9}
                />
              )}
            </span>
          </TextLine>
        </Click>,
      )
      const cmd = x.task?.command
      if (x.task && x.task.id === task?.id)
        for (const [i, l] of [
          ...(cmd ? [`$ ${cmd.replace(/\s+/g, ' ')}`] : []),
          ...(out || t('panel.noOutput')).split('\n'),
        ].entries())
          body.push(
            <TextLine
              key={`o ${i}`}
              fg={i === 0 && cmd ? C.dim : out ? C.text : C.dim}
            >
              <span fg={C.dim}>{'  │ '}</span>
              {cut(l, w - 6)}
            </TextLine>,
          )
    })
    const h = Math.min(lines - 2, Math.max(1, body.length) + 3),
      from = windowStart(at, body.length, h - 3)
    keysHint = t('tui.tasksKeys')
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={h}
        width={w}
        hint={keysHint}
      >
        {!taskRows.length && <text fg={C.dim}>{t('tasks.none')}</text>}
        {body.slice(from, from + h - 3)}
      </Popup>
    )
  } else if (pop?.k === 'rename') {
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={pop.note ? 7 : 4}
        width={72}
        hint={pop.picks?.length ? t('tui.kits.answerKeys', { picks: pop.picks.join(' ') }) : t('tui.renameKeys')}
      >
        {pop.hide ? (
          <text fg={C.text}>{`${'•'.repeat(pop.q.length)}▏`}</text>
        ) : (
          <input
            focused
            maxLength={4000}
            value={pop.q}
            onInput={(v: string) => setPop((m) => (m?.k === 'rename' ? { ...m, q: v } : m))}
          />
        )}
        {pop.note && <text fg={C.dim}>{pop.note}</text>}
      </Popup>
    )
  } else if (pop?.k === 'log') {
    // A failed install's log (client/installs/installs.ts): its command and exit, then its output, scrolled.
    const x = installOf(pop.key)
    popup = x && (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={lines - 2}
        width={100}
        hint={t('tui.logKeys')}
      >
        <text
          fg={C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {t('install.exit', { code: x.code ?? -1 })}
        </text>
        <scrollbox
          ref={docRef}
          flexGrow={1}
        >
          <text fg={C.text}>{logText(x.log)}</text>
          {x.sudo && <text fg={C.warn}>{t('install.sudo', { tool: toolName(x.tool), host: x.host })}</text>}
        </scrollbox>
      </Popup>
    )
  } else if (pop?.k === 'choose' && scrolls(pop)) {
    const a = pop.ask,
      d = pop.dispute,
      v = pop.verdict
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={lines - 2}
        width={pop.lane ? cols : 100}
        hint={pop.hint ?? t('tui.confirmKeys')}
      >
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {pop.text}
        </text>
        {pop.fmt && segsText(pop.fmt)}
        {pop.doc !== undefined && !pop.card && (
          <text
            fg={C.dim}
            flexShrink={0}
          >
            {pop.note ?? t('factory.doc')}
          </text>
        )}
        <scrollbox
          ref={docRef}
          flexGrow={1}
        >
          {pop.lane || pop.talk ? (
            (pop.lane ? laneLines(pop.lane, cols - 6) : talkLines(pop.talk!, Math.min(cols - 4, 100) - 2)).map(
              (l, j) => (
                <text
                  key={j}
                  wrapMode="none"
                >
                  {l.map(([x, tone], n) => (
                    <span
                      key={n}
                      fg={C[tone ?? 'text']}
                    >
                      {x}
                    </span>
                  ))}
                </text>
              ),
            )
          ) : (
            <>
              {a && (
                <LineQuestion
                  question={a.text}
                  options={a.options}
                  live
                />
              )}
              {d && (
                <Dispute
                  criterion={d.criterion}
                  text={d.text}
                  why={d.why}
                  evidence={d.evidence}
                  live
                />
              )}
              {v && (
                <Verdict
                  criteria={v.criteria}
                  notes={v.notes}
                  by={pop.verdictBy}
                />
              )}
              {pop.doc !== undefined
                && (pop.card ? (
                  <AskBlock
                    head={pop.card}
                    live
                  >
                    {(pop.note ?? t('factory.doc')) ? <text fg={C.warn}>{pop.note ?? t('factory.doc')}</text> : null}
                    <markdown
                      content={pop.doc}
                      syntaxStyle={syntax}
                      fg={C.text}
                    />
                  </AskBlock>
                ) : (
                  <markdown
                    content={pop.doc}
                    syntaxStyle={syntax}
                    fg={C.text}
                  />
                ))}
              {pop.story?.map((l, n) => segsText(l, '', n))}
            </>
          )}
        </scrollbox>
      </Popup>
    )
  } else if (pop?.k === 'choose') {
    // the question's block: its margin and header, then its label and text wrapped inside its rule (width − 2), by line
    const a = pop.ask,
      qw = Math.max(1, Math.min(cols - 4, 72) - 4)
    const rowsOf = (s: string) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(width(l) / qw)), 0)
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={
          popRows(pop.text)
          + (a
            ? 2
              + rowsOf(t('factory.question'))
              + rowsOf(a.text)
              + (a.options ?? []).reduce((n, o, k) => n + rowsOf(optionLine(o, k)), 0)
            : 0)
        }
        width={72}
        hint={pop.hint ?? t('tui.confirmKeys')}
      >
        <text fg={pop.hint ? C.warn : C.err}>{pop.text}</text>
        {a && (
          <LineQuestion
            question={a.text}
            options={a.options}
            live
          />
        )}
      </Popup>
    )
  } else if (pop?.k === 'approve' && apReq) {
    const more = pendList().length - 1
    keysHint = fit(
      [
        // its answers (answersOf), as the chat's prompt offers them; a plan keeps its own (no s)
        ...answersOf(apReq).flatMap((a) =>
          a === 'stop' && planOf(apReq) !== undefined
            ? []
            : [
                `${ANSWER_KEY[a]} ${a === 'always' ? t(apReq.always ? 'tui.ask.alwaysMenu' : 'tui.ask.rule') : t(AP_WORD[a])}`,
              ],
        ),
        ...(more > 0 ? [`! ${t('tui.ap.next', { n: more })}`] : []),
        `enter ${t('tui.ap.open')}`,
      ],
      cols - 2,
      `esc ${t('tui.ap.back')}`,
    )
  } else if (pop?.k === 'form') {
    const fields = formFields(pop)
    const n = slashList.length || mentionList.length, // slashRows: the commands, else the @ or # candidates
      menu = formPrompt(pop) && n ? Math.min(SLASH_MAX, n) + 1 + (slashErr ? 1 : 0) : 0
    keysHint = formPrompt(pop)
      ? t(pop.ws ? 'tui.formPromptKeysNew' : 'tui.formPromptKeys')
      : pop.ws
        ? t('tui.formKeysNew')
        : t('tui.formKeys')
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={fields.reduce((n, f) => n + (f.rows ?? 1), 0) + menu + 3}
        hint={keysHint}
      >
        <Form
          fields={fields}
          values={pop.values}
          focus={pop.focus}
          width={Math.min(cols - 4, 100) - 2}
          onInput={(k, v) => setPop((m) => (m?.k === 'form' ? { ...m, values: { ...m.values, [k]: v } } : m))}
          onSubmit={(k, v) => run(submitForm(pop, { ...pop.values, [k]: v }))}
          pick={(focus) => {
            setPop({ ...pop, focus })
            // a button's enter (no chat, the model menu); a choice's would send the form
            if (fields[focus]!.key === 'skip' || fields[focus]!.shown !== undefined) press('return')
          }}
        />
        {menu > 0 && (
          <box
            flexDirection="column"
            flexShrink={0}
          >
            {slashRows(SLASH_MAX, Math.min(cols - 4, 100) - 2)}
          </box>
        )}
      </Popup>
    )
  }
  return { popup, keysHint }
}
