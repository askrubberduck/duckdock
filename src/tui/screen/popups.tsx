import { type SyntaxStyle } from '@opentui/core'
import { type ReactNode } from 'react'

import { todoCount } from '../../client/steps.ts'
import { lastLines, taskAge } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { LineQuestion, Dispute, Verdict, AskBlock } from '../cards.tsx'
import { type Composer } from '../hooks/use-composer.ts'
import { type ChatForm } from '../hooks/use-form.tsx'
import { type Keys } from '../hooks/use-keys.ts'
import { type Loadout } from '../hooks/use-loadout.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Running } from '../hooks/use-running.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { type WsOps } from '../hooks/use-ws-ops.ts'
import { termPanel } from '../items/factory-term.ts'
import { type Pop, type Item, type Cell } from '../items/pop.ts'
import { width, selAt, windowStart, cut, fit } from '../keys.ts'
import { laneLines, optionLine } from '../lane.ts'
import { findProject, parentOf, scrolls, SLASH_MAX, run } from '../nav.ts'
import { Popup, MenuList, Form, segsText } from '../popup.tsx'
import { C, Click } from '../views.tsx'

type PopupViewModel = Pick<Loadout, 'modelTarget' | 'slotLabel'>
  & Pick<Nav, 'ctx' | 'cur' | 'docRef' | 'pop' | 'setPop'>
  & Pick<WsOps, 'prView'>
  & Pick<Keys, 'press'>
  & Pick<Running, 'details' | 'task' | 'taskKey' | 'taskOut'>
  & Pick<Prompts, 'apReq' | 'pendList' | 'scopeOf'>
  & Pick<ChatForm, 'formFields' | 'formPrompt' | 'submitForm'>
  & Pick<Slash, 'slashList'>
  & Pick<Composer, 'slashErr'> & {
    cols: number
    lines: number
    menuItems: (m: Extract<Pop, { k: 'menu' }>) => Item[]
    facHosts: () => Cell[][]
    facLog: (w: number, n: number) => Cell[][] // the log box's last n rows, each cut to w (factoryLog)
    facInsp: () => { title: string; lines: (w: number) => Cell[][] } | null // /factory's i: the selected row's inspector; H: a host's panel; L: the legend
    facStats: (max: number) => Cell[]
    facBanner: () => string // the stopped line's (andon), '' while it runs
    slashRows: (max: number, w: number) => ReactNode
    syntax: SyntaxStyle
  }
// The open popup: a menu, the tasks, a rename, a choice (with its doc, card or question) or the form; and its keys.
export function popupView(m: PopupViewModel) {
  const {
    apReq,
    cols,
    ctx,
    cur,
    details,
    docRef,
    facBanner,
    facHosts,
    facInsp,
    facLog,
    facStats,
    formFields,
    formPrompt,
    lines,
    menuItems,
    modelTarget,
    pendList,
    pop,
    prView,
    press,
    scopeOf,
    setPop,
    slashErr,
    slashList,
    slashRows,
    slotLabel,
    submitForm,
    syntax,
    task,
    taskKey,
    taskOut,
  } = m
  const popRows = (text: string) =>
    3 + text.split('\n').reduce((n, l) => n + Math.ceil(width(l) / Math.max(1, Math.min(cols - 4, 72) - 2)), 0) // a 72-wide confirm's, by line
  let popup: ReactNode = null
  let keysHint: string | null = null
  const popName = (p: Pop): string => {
    if (p.k !== 'menu')
      return p.k === 'rename'
        ? p.text
        : p.k === 'tasks'
          ? t('tasks.title')
          : p.k === 'form'
            ? t(p.kind === 'new' ? 'tui.newSession' : 'tui.importSession')
            : p.k === 'choose' && p.title
              ? p.title
              : t('tui.confirm')
    if (p.title) return p.title
    const tg = p.kind === 'models' ? modelTarget(p.back) : undefined
    return p.kind === 'help'
      ? t('tui.helpTitle', { panel: ctx === 'chats' ? t('tui.chatView') : t(`tui.p.${ctx}`) })
      : p.kind === 'models'
        ? `${t('models.model')} · ${tg ? `${tg.slot.agent} · ${slotLabel(tg.host, tg.slot, tg.project)}` : ''}`
        : p.kind === 'add'
          ? t('modal.addProject')
          : p.kind === 'palette'
            ? t('tui.paletteTitle')
            : p.kind === 'checks'
              ? `${t('pr.checks')} · #${prView?.n}`
              : p.kind === 'host'
                ? t('tui.hostTitle', { host: p.host! })
                : p.kind === 'usage' && cur
                  ? t('tui.usageTitle', { agent: cur.session.agent, host: cur.host.name })
                  : p.kind === 'findings'
                    ? t('review.findingsTitle')
                    : p.kind === 'todos'
                      ? `${t('todos.title')}${cur?.session.todos?.length ? ` ${todoCount(cur.session.todos).done}/${cur.session.todos.length}` : ''}`
                      : p.kind === 'trust'
                        ? t('tui.trust', { name: findProject(p.host!, p.project!)?.name ?? '' })
                        : p.kind === 'tickets'
                          ? t('tui.ticketsTitle')
                          : p.kind === 'factory'
                            ? t('factory.title')
                            : p.kind === 'facSettings'
                              ? `${t('factorySettings.open')} · ${p.host}`
                              : p.kind === 'labs'
                                ? t('labs.title')
                                : p.kind === 'devices'
                                  ? t('settings.page.devices')
                                  : p.kind === 'turns'
                                    ? t(
                                        p.how === 'review'
                                          ? 'review.turn'
                                          : p.how === 'reset'
                                            ? 'fork.reset'
                                            : p.how === 'workspace'
                                              ? 'fork.workspace'
                                              : 'fork.tab',
                                      )
                                    : t('tui.k.log')
  }
  // A nested popup's title: its path, "palette › host · local" (Popup cuts it from the left).
  const trail = (p: Pop | undefined): string =>
    p ? `${trail(parentOf(p))}${p.k === 'menu' && p.kind === 'palette' ? t('tui.palette') : popName(p)} › ` : ''
  const popTitle = (p: Pop) => trail(parentOf(p)) + popName(p)
  if (pop?.k === 'menu') {
    const items = menuItems(pop)
    // /factory from 100 columns: the Terminal view, the whole screen, the host panel beside the list (172+) or above it
    const term = pop.kind === 'factory' && cols >= 100,
      side = termPanel(cols),
      all = term ? facHosts() : []
    const h = term
      ? lines - 2
      : Math.min(
          lines - 2,
          Math.max(
            items.reduce((n, x) => n + (x.lines?.length ?? 1), 0),
            1,
          ) + 4,
        )
    // the panel's rows, two a host: those that fit (above the list, it keeps 6 rows), then +N for the rest
    const rows = side ? h - 5 : h - 12,
      shown = all.length <= rows ? all.length / 2 : Math.floor(Math.max(0, rows - 1) / 2),
      rest = all.length / 2 - shown
    const hosts: Cell[][] =
      rows < 1
        ? []
        : [...all.slice(0, shown * 2), ...(rest ? [[[t('factory.term.more', { n: rest }), C.dim] satisfies Cell]] : [])]
    const over = hosts.length && !side ? hosts.length + 2 : 0
    // i: the selected row's inspector, in the host panel's place at 172+, else a popup over the list
    const insp = pop.kind === 'factory' && (pop.insp || pop.hostP || pop.legend) ? facInsp() : null
    const banner = pop.kind === 'factory' ? facBanner() : ''
    // its lines that fit n rows, then +N for the rest
    const upTo = (ls: Cell[][], n: number): Cell[][] =>
      ls.length <= n
        ? ls
        : [...ls.slice(0, Math.max(0, n - 1)), [[t('factory.insp.more', { n: ls.length - Math.max(0, n - 1) }), C.dim]]]
    const inspW = Math.min(cols - 4, 100) - 2,
      inspAll = insp && !side ? insp.lines(inspW) : []
    const title = popTitle(pop)
    keysHint =
      pop.kind === 'views'
        ? t('view.keysHint')
        : pop.kind === 'add'
          ? t('tui.addKeys')
          : pop.kind === 'help'
            ? t('tui.helpKeys')
            : pop.kind === 'tickets'
              ? t('tui.ticketKeys')
              : pop.kind === 'factory'
                ? t(
                    pop.legend && insp
                      ? 'factory.legend.keys'
                      : pop.hostP && insp
                        ? 'factory.host.keys'
                        : insp
                          ? 'factory.insp.keys'
                          : 'tui.factoryKeys',
                  )
                : pop.kind === 'facSettings'
                  ? t('factorySettings.tui.keys')
                  : t('tui.menuKeys')
    const list = (
      <MenuList
        q={pop.q}
        items={items}
        idx={selAt(pop, items)}
        height={h - 4 - over - (term ? 1 : 0) - (term && banner ? 1 : 0)}
        prompt={pop.kind === 'add' ? `${pop.host}:` : '/'}
        pick={(idx) => (setPop({ ...pop, idx, sel: items[idx]?.id }), press('return'))}
      />
    )
    const hostBox = hosts.length > 0 && (
      <box
        border
        borderColor={C.dim}
        title={t('factory.term.hosts')}
        flexDirection="column"
        flexShrink={0}
        {...(!side && { height: over })}
      >
        {hosts.map((l, n) => segsText(l, '', n))}
      </box>
    )
    // the log's rows: the column's (as the inspector's) less the hosts' box
    const logRows =
      term && side && !insp ? facLog(side - 2, h - 6 - (banner ? 1 : 0) - (hosts.length ? hosts.length + 2 : 0)) : []
    const panel =
      side && insp ? (
        <box
          border
          borderColor={C.accent}
          title={cut(insp.title, side - 4)}
          flexDirection="column"
          flexShrink={0}
          width={side}
          marginLeft={1}
        >
          {upTo(insp.lines(side - 2), h - 6 - (banner ? 1 : 0)).map((l, n) => segsText(l, '', n))}
        </box>
      ) : side ? (
        // 172+: the hosts, then the log in the rest of the column
        (hostBox || logRows.length > 0) && (
          <box
            flexDirection="column"
            flexShrink={0}
            width={side}
            marginLeft={1}
          >
            {hostBox}
            {logRows.length > 0 && (
              <box
                border
                borderColor={C.dim}
                title={t('factory.log')}
                flexDirection="column"
                flexGrow={1}
              >
                {logRows.map((l, n) => segsText(l, '', n))}
              </box>
            )}
          </box>
        )
      ) : (
        hostBox
      )
    const inspPop = insp && !side && (
      <Popup
        title={pop.hostP || pop.legend ? insp.title : `${t('factory.insp.title')} · ${insp.title}`}
        cols={cols}
        rows={lines}
        height={inspAll.length + 3}
        width={100}
        hint={keysHint}
      >
        {upTo(inspAll, lines - 5).map((l, n) => segsText(l, '', n))}
      </Popup>
    )
    popup = (
      <>
        <Popup
          title={title}
          cols={cols}
          rows={lines}
          height={h}
          width={
            term ? cols - 4 : pop.kind === 'log' || pop.kind === 'factory' || pop.kind === 'facSettings' ? 100 : 72
          }
          hint={keysHint}
          border={banner ? C.err : undefined}
        >
          {term ? (
            <box
              flexDirection="column"
              flexGrow={1}
            >
              {banner && (
                <text
                  fg={C.err}
                  flexShrink={0}
                  wrapMode="none"
                >
                  {cut(banner, cols - 6)}
                </text>
              )}
              {segsText(facStats(cols - 6))}
              <box
                flexDirection={side ? 'row' : 'column'}
                flexGrow={1}
              >
                {!side && panel}
                <box
                  flexDirection="column"
                  flexGrow={1}
                >
                  {list}
                </box>
                {!!side && panel}
              </box>
            </box>
          ) : (
            list
          )}
        </Popup>
        {inspPop}
      </>
    )
  } else if (pop?.k === 'tasks' && cur) {
    const n = details.length,
      from = windowStart(pop.idx, n, 8),
      now = Date.now(),
      width = Math.max(1, Math.min(cols - 4, 100)),
      h = Math.min(lines - 2, Math.max(1, Math.min(8, n)) + (task ? 21 + +!!task.command : 0) + 3)
    const fg = { running: C.dim, completed: C.ok, failed: C.err, stopped: C.dim } as const
    const text = task && taskOut?.for === taskKey ? lastLines(taskOut.text) : ''
    keysHint = t('tui.tasksKeys')
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={h}
        width={width}
        hint={keysHint}
      >
        {!n && <text fg={C.dim}>{t('tasks.none')}</text>}
        {details
          .slice(from)
          .slice(0, 8)
          .map(({ id, task: x, line }, i) => {
            const idx = from + i,
              on = idx === pop.idx,
              who = x?.name ?? x?.agentType,
              lead = who ? cut(`${who} · `, Math.floor((width - 35) / 2)) : ''
            return (
              <Click
                key={id}
                click={() => setPop({ ...pop, idx })}
              >
                <text
                  height={1}
                  flexShrink={0}
                  wrapMode="none"
                  bg={on ? C.selBg : undefined}
                >
                  {x ? (
                    <>
                      <span fg={fg[x.status]}>
                        {x.status === 'running' ? '⧗' : x.status === 'completed' ? '✓' : '✕'}{' '}
                      </span>
                      <span fg={C.dim}>{t(`tasks.${x.kind}`).padEnd(7)}</span>
                      {lead && <span fg={C.text}>{lead}</span>}
                      <span fg={C.text}>
                        {cut(x.description, width - 35 - lead.length).padEnd(width - 34 - lead.length)}
                      </span>
                      <span fg={C.dim}>
                        {taskAge(x, now).padStart(8)}
                        {'  '}
                        {t(`tasks.${x.status}`)}
                      </span>
                    </>
                  ) : (
                    line && (
                      <>
                        {/* an agent in the turn (its step, no output to show) or a script (enter: its log) */}
                        <span fg={line.kind === 'script' ? C.ok : C.dim}>{line.text.slice(0, 2)}</span>
                        <span fg={C.dim}>{t(line.kind === 'script' ? 'tasks.script' : 'tasks.agent').padEnd(7)}</span>
                        <span fg={C.text}>{cut(line.text.slice(2), width - 35).padEnd(width - 34)}</span>
                        <span fg={C.dim}>
                          {''.padStart(8)}
                          {'  '}
                          {t('tasks.running')}
                        </span>
                      </>
                    )
                  )}
                </text>
              </Click>
            )
          })}
        {task && (
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.selBg}
          >
            {'─'.repeat(Math.max(0, width - 2))}
          </text>
        )}
        {task?.command && (
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.dim}
          >
            {cut(`$ ${task.command.replace(/\s+/g, ' ')}`, width - 2)}
          </text>
        )}
        {task && (
          <text
            fg={text ? C.text : C.dim}
            wrapMode="none"
          >
            {text || t('panel.noOutput')}
          </text>
        )}
      </Popup>
    )
  } else if (pop?.k === 'rename') {
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={4}
        width={72}
        hint={t('tui.renameKeys')}
      >
        <input
          focused
          value={pop.q}
          onInput={(v: string) => setPop((m) => (m?.k === 'rename' ? { ...m, q: v } : m))}
        />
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
          {pop.lane ? (
            laneLines(pop.lane, Math.min(cols - 4, pop.lane ? cols : 100) - 2).map((l, j) => (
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
            ))
          ) : (
            <>
              {a && (
                <LineQuestion
                  to={a.to}
                  question={a.question}
                  options={a.options}
                  unanswered={a.unanswered}
                  product={a.product}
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
              + rowsOf(a.question)
              + (a.options ?? []).reduce((n, o, k) => n + rowsOf(optionLine(o, k)), 0)
            : 0)
        }
        width={72}
        hint={pop.hint ?? t('tui.confirmKeys')}
      >
        <text fg={pop.hint ? C.warn : C.err}>{pop.text}</text>
        {a && (
          <LineQuestion
            to={a.to}
            question={a.question}
            options={a.options}
            unanswered={a.unanswered}
            product={a.product}
            live
          />
        )}
      </Popup>
    )
  } else if (pop?.k === 'approve' && apReq) {
    const more = pendList().length - 1
    keysHint = fit(
      [
        `y ${t('tui.ap.allow')}`,
        `a ${t('tui.ap.always', { scope: cut(scopeOf(apReq), Math.max(6, cols - 66)) /* the other keys take ~66 */ })}`,
        `n ${t('tui.ap.deny')}`,
        ...(apReq.always ? [`N ${t('tui.ap.never')}`] : []),
        ...(more > 0 ? [`! ${t('tui.ap.next', { n: more })}`] : []),
        `enter ${t('tui.ap.open')}`,
      ],
      cols - 2,
      `esc ${t('tui.ap.back')}`,
    )
  } else if (pop?.k === 'form') {
    const fields = formFields(pop)
    const menu =
      formPrompt(pop) && slashList.length ? Math.min(SLASH_MAX, slashList.length) + 1 + (slashErr ? 1 : 0) : 0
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
