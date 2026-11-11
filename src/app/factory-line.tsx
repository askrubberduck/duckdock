/** @jsxImportSource react */
// Factory › Line: the Andon board, one list of every project's rows by lane (lane.ts) with their acts, the right
// column (ways in, the done shelf, the legend) and each project's outcomes, lessons and log.
import { Fragment, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type JSX } from 'react'

import { journal } from '../client/factory-log.ts'
import {
  acceptable,
  backlogOf,
  candidateOf,
  epicOf,
  escapable,
  laneOf,
  linkOf,
  type LineStats,
  classable,
  classTip,
  classNames,
  critsOf,
  factsOf,
  HUMAN_FACTS,
  MERGE_FACTS,
  nestOf,
  nowOf,
  pathOf,
  pipsOf,
  isCurrent,
  loopOf,
  type Station,
  pathText,
  queueIn,
  RELEASE_FACTS,
  sectionsOf,
  mergeLine,
  shelfLine,
  shelfOf,
  short,
  stagesOf,
  standing,
  titleOf,
  unowned,
} from '../client/lane.ts'
import { CRITERION_LOOK, fmtTime, REWORK_GLYPH, REWORK_ROLE, WAIT_GLYPH } from '../client/look.ts'
import { ageOf, FLASH_MS, litOf, MOTION_MS, STAMP_MS } from '../client/motion.ts'
import { ago, state } from '../client/store.ts'
import { pulsing, type Loads } from '../client/system.ts'
import { kindName, t } from '../i18n/index.ts'
import {
  type AgentKind,
  RUNNING,
  type FactoryItem,
  type Project,
  type Result,
  type Session,
  type SessionId,
} from '../protocol.ts'
import { Facts, hostBoard, releaseRow } from './factory-board.tsx'
import { EnqueueForm } from './factory-enqueue.tsx'
import { Inspect, ReleaseInspect, type InspectAct } from './factory-inspect.tsx'
import { Lessons } from './factory-lessons.tsx'
import type { NeedEntry } from './factory-needs.tsx'
import {
  viewTip,
  openView,
  summary,
  outcomes,
  kindsLine,
  routeLine,
  WaysIn,
  legendBody,
  Stages,
  type FactoryProject,
} from './factory-parts.tsx'
import type { Enqueue, FactoryView, Lists, SetUp } from './factory.tsx'
import { Pips } from './lane.tsx'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, type Anchor, type MenuItems } from './ui/menu.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

export type LineModel = {
  client: Client
  pre: Enqueue | undefined
  lists: Lists
  err: string
  tick: number
  form: boolean
  answering: string
  bare: string
  escaping: { k: string; why: string }
  drag: string // the queued row being dragged to a new place in its project's queue, its k
  ctx: { at: Anchor; items: MenuItems; k?: string } | null
  insp: string // the inspector open: a row's k, a release's rel:<host>/<project>; '' none
  shown: [string, Result<'factory.list'>][]
  loads: Loads
  projects: FactoryProject[]
  candidates: { host: string; p: Project }[]
  first: FactoryProject | undefined
  inbox: NeedEntry[]
  needK: Set<string>
  gateK: Set<string>
  stats: LineStats // the line's numbers over every project shown (the board's sign)
}
export type LineActions = {
  go: (fv: FactoryView) => void
  openChat: (host: string, s: Session) => void
  openTicket: ((key: string) => void) | undefined
  setUp: SetUp
  setTick: Dispatch<SetStateAction<number>>
  setGsel: Dispatch<SetStateAction<string>>
  setAnswering: Dispatch<SetStateAction<string>>
  setBare: Dispatch<SetStateAction<string>>
  setEscaping: Dispatch<SetStateAction<{ k: string; why: string }>>
  setDrag: Dispatch<SetStateAction<string>>
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems; k?: string } | null>>
  setInsp: Dispatch<SetStateAction<string>>
  act: (p: Promise<unknown>) => Promise<void>
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  row: (p: FactoryProject, i: FactoryItem, compact?: boolean, depth?: number) => JSX.Element
}

// A row's acts (lineRow's, a shelf line's): all in its menu (right-click or ⋯) and its inspector's buttons, there
// with its ticket and its chat. open: its Needs you entry, open under it (opening it closes the inspector, as the
// escape's reason does); opens: its ticket page (the Gate).
function rowActs(
  p: FactoryProject,
  i: FactoryItem,
  { client, answering, escaping, inbox, needK, gateK }: LineModel,
  { go, openChat, openTicket, setGsel, setAnswering, setEscaping, setInsp, act, chatOf }: LineActions,
) {
  const k = `${p.host}/${p.id}/${i.key}`,
    open = answering === k && inbox.find((x) => x.k === k)
  const opens = gateK.has(k) ? () => (setGsel(k), go('gate')) : openTicket && (() => openTicket(i.key))
  const call =
    (
      m: 'factory.gate' | 'factory.stop' | 'factory.accept' | 'factory.resolve' | 'factory.settle' | 'factory.class',
      rest: object = {},
    ) =>
    () =>
      act(client.call(p.host, m, { project: p.id, key: i.key, ...rest } as never))
  const chat = chatOf(p.host, i)
  const acts: InspectAct[] = [
    ...(needK.has(k)
      ? [
          {
            label: t('factory.lane.answer'),
            act: () => (setAnswering(open ? '' : k), setInsp('')),
            primary: true,
          },
        ]
      : []),
    ...(gateK.has(k) && !i.writes
      ? [{ label: t('factory.enqueue'), act: call('factory.gate', { verdict: 'go' }), primary: true }]
      : []), // a write batch: its rows are the Gate's
    ...(acceptable(i, p.config)
      ? [
          {
            label: t('factory.accept.sha', { sha: short(i.sha!) }),
            title: i.sha!,
            act: call('factory.accept', { verdict: 'accept' }),
            primary: true,
          },
        ]
      : []),
    ...(RUNNING.includes(i.state) ? [{ label: t('factory.stop'), act: call('factory.stop') }] : []),
    ...(gateK.has(k) && !i.writes
      ? [{ label: t('factory.kill'), act: call('factory.gate', { verdict: 'kill' }), danger: true }]
      : []),
    ...(i.state === 'pr'
      ? [{ label: t('factory.drop'), act: call('factory.resolve', { to: 'dropped' }), danger: true }]
      : []),
    ...(i.unsettled
      ? [{ label: t('factory.settle'), title: t('factory.settleWhy'), act: call('factory.settle') }]
      : []),
    ...p.views.map((name) => {
      const v = i.views?.find((x) => x.name === name)
      return {
        label: name,
        title: viewTip(v, name),
        disabled: v?.state === 'building',
        act: () => openView(p.host, i, name),
      }
    }),
    ...(classable(i)
      ? classNames(p.config)
          .filter((x) => x !== i.class)
          .map((x) => ({ label: t('factory.classSet', { cls: x }), act: call('factory.class', { class: x }) }))
      : []),
    ...(escapable(i)
      ? [
          {
            label: t('factory.escape'),
            act: () => (setEscaping(escaping.k === k ? { k: '', why: '' } : { k, why: '' }), setInsp('')),
          },
        ]
      : []),
  ]
  const goes = [
    ...(opens ? [{ label: t('work.menu.openTicket'), act: opens }] : []),
    ...(chat ? [{ label: t('work.openChat'), act: () => openChat(p.host, chat) }] : []),
  ]
  // Inspect: as a click on the row, focused (the closing menu's row is gone)
  const inspect = () => {
    globalThis.document?.querySelector<HTMLElement>(`[data-inspect="${CSS.escape(k)}"] button`)?.focus()
    setInsp(k)
  }
  const items = (): MenuItems => [
    ...acts.map(({ label, title, danger, disabled, act }) => ({ label, title, danger, disabled, act })),
    ...(acts.length ? [null] : []),
    { label: t('factory.insp.open'), act: inspect },
    ...goes,
  ]
  return { k, open, acts: [...acts, ...goes], items }
}

// A held run's escaped defect, told (factory.escape): its reason, required, and Send.
const escapeForm = (
  p: FactoryProject,
  i: FactoryItem,
  { client, escaping }: LineModel,
  { setEscaping, act }: LineActions,
) => (
  <div className="fac-acts">
    <input
      autoFocus
      aria-label={t('factory.escapeWhy')}
      placeholder={t('factory.escapeWhy')}
      value={escaping.why}
      onChange={(e) => setEscaping({ k: `${p.host}/${p.id}/${i.key}`, why: e.target.value })}
    />
    <button
      className="sm primary"
      disabled={!escaping.why.trim()}
      onClick={() =>
        act(
          client
            .call(p.host, 'factory.escape', { project: p.id, key: i.key, reason: escaping.why.trim() })
            .then(() => setEscaping({ k: '', why: '' })),
        )
      }
    >
      {t('factory.escapeSend')}
    </button>
  </div>
)

// A row of the line, a card: line 1 its key, kind and title; line 2 its stage pips, its builder → its inspector, host,
// class and epic; then its stations (Path, a compact row's off: queued, blocked, the release it shipped in) and what
// it does now under them (standing), the human's in the accent, blocked red. A click or Enter opens its inspector
// (its acts and $ there); its acts in its menu too (right-click or ⋯). A queued row drags to a new place in its
// project's queue (factory.rank): dropped on another's top half, before it; on its bottom half, before the next one.
// depth: a follow-up's under its parent (nestOf), indented, └ outside it. Its Needs you entry opens under it, answered
// in place (the same call: gone everywhere). With its entry, its menu or its inspector open it is ringed; a halted
// project's goes grey (andon). With more than one project on the line, it names its own.
export const lineRow = (
  p: FactoryProject,
  i: FactoryItem,
  m: LineModel,
  a: LineActions,
  compact = false,
  depth = 0,
) => {
  const { client, escaping, drag, ctx, insp, projects } = m,
    { setDrag, setCtx, setInsp, act } = a
  const { k, open, items } = rowActs(p, i, m, a),
    pk = `${p.host}/${p.id}/`,
    queued = i.state === 'queued' && !i.blocked,
    dragged = drag.startsWith(pk) ? drag.slice(pk.length) : '',
    target = queued && !!dragged && dragged !== i.key,
    s = standing(i, p.items, p.config),
    link = linkOf(i.reason),
    stages = compact ? null : stagesOf(p.decisions, i)
  const toggle = () => setInsp(insp === k ? '' : k),
    // a follow-up's: the card and what hangs under it, its depth's indent (the first level's is .child's)
    indent = depth > 1 ? { marginLeft: depth * 26 } : undefined,
    under = depth > 0 ? { marginLeft: depth * 26 + 10 } : undefined
  return (
    <Fragment key={k}>
      <div
        className={[
          'fac-row',
          s.tone,
          compact && 'compact',
          depth > 0 && 'child',
          drag === k && 'dragging',
          target && 'drop-ok',
          (open || ctx?.k === k || insp === k) && 'sel',
          p.halted && 'andon',
          ageOf('flash', k) < FLASH_MS && 'fac-flash',
          ageOf('join', k) < STAMP_MS * 2 && 'fac-joining',
        ]
          .filter(Boolean)
          .join(' ')}
        style={indent}
        role="group"
        aria-label={`${i.key} ${titleOf(i)}`}
        // its inspector's anchor: a press on the card while it is open closes it, it does not open it again
        aria-haspopup="dialog"
        aria-expanded={insp === k}
        title={queued ? t('factory.dragHint') : undefined}
        data-key={i.key}
        data-state={i.state}
        data-lane={laneOf(i)}
        data-inspect={k}
        // the belt under its path while it is built: no wait, no question, its line on (motion.ts)
        data-belt={i.state === 'working' && !nowOf(i, Date.now())?.mark && !p.halted && !p.paused ? true : undefined}
        draggable={queued}
        onClick={(e) => !(e.target as Element).closest?.('button, a, input') && toggle()}
        // setDrag after dragstart, as work.tsx's: rendering the drop targets in it would end the drag at once
        onDragStart={(e) =>
          queued
          && ((e.dataTransfer.effectAllowed = 'move'),
          e.dataTransfer.setData('text/x-dd-rank', k),
          setTimeout(() => setDrag(k)))
        }
        onDragEnd={() => setDrag('')}
        onDragOver={(e) => target && e.preventDefault()}
        onDrop={(e) => {
          if (!target) return
          e.preventDefault()
          setDrag('')
          const r = e.currentTarget.getBoundingClientRect(),
            qs = queueIn(p.items, p.id).filter((x) => x.key !== dragged),
            before = e.clientY < r.top + r.height / 2 ? i.key : (qs[qs.indexOf(i) + 1]?.key ?? null)
          void act(client.call(p.host, 'factory.rank', { project: p.id, key: dragged, before }))
        }}
        onMouseDown={(e) => e.button === 2 && e.preventDefault()}
        onContextMenu={(e) => (e.preventDefault(), setCtx({ at: { x: e.clientX, y: e.clientY }, items: items(), k }))}
      >
        <div className="meta">
          <div className="t1">
            <span className="key">
              {i.key}
              {i.run > 1 ? <span className="dim">#{i.run}</span> : null}
            </span>
            <span className="kind">{kindName(i.kind)}</span>
            <button
              className="ttl"
              aria-haspopup="dialog"
              aria-expanded={insp === k}
              onClick={toggle}
            >
              {titleOf(i)}
            </button>
          </div>
          <div className="t2">
            <Pips ps={pipsOf(i)} />
            {i.agent && (
              <span className={`agent-glyph a-${i.agent}`}>
                {'◆'}
                {i.agent}
              </span>
            )}
            {i.reviewerAgent && <span>→ {i.reviewerAgent}</span>}
            <span>{projects.length > 1 ? `${p.name} · ${p.host}` : p.host}</span>
            {i.class && (
              <span
                data-class={i.class}
                title={classTip(i)}
              >
                {i.class}
              </span>
            )}
            {i.parent && <span>↳ {epicOf(i)}</span>}
          </div>
        </div>
        <div className="trk">
          {compact ? (
            i.release && <span className="mono dim">{i.release}</span>
          ) : (
            <Path
              p={p}
              i={i}
            />
          )}
          <div
            className={`doing ${s.tone}`}
            title={s.text}
          >
            {s.text}
            {link && (
              <button
                className="link small"
                title={link}
                onClick={() => links.open(link)}
              >
                {' '}
                <Icon
                  name="arrowUpRight"
                  size={12}
                />
              </button>
            )}
          </div>
        </div>
        <IconButton
          icon="more"
          className="dots reveal"
          label={t('menu.more')}
          onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items(), k })}
        />
      </div>
      {stages && (stages.fast.length > 0 || stages.product) && (
        <div
          className="fac-stages"
          data-stages={i.key}
          style={under}
        >
          <Stages
            s={stages}
            config={p.config}
            fresh={ageOf('decide', k) < MOTION_MS}
          />
        </div>
      )}
      {open && (
        <div
          className="fac-ans"
          data-answer={i.key}
          style={under}
          ref={focusFirst}
          {...open.attr}
        >
          {open.body()}
        </div>
      )}
      {escaping.k === k && (
        <div
          className="fac-ans"
          data-escape={i.key}
          style={under}
        >
          {escapeForm(p, i, m, a)}
        </div>
      )}
    </Fragment>
  )
}

// The Line: the Andon board over the list and the right column. The list: every project's rows in one table, by lane
// (sectionsOf over them all; the release candidates' runs joined on top), each project's release row and backlog, then
// each project's numbers, lessons and log folded; the right column: the ways in, the done shelf, the legend.
export const factoryLine = (m: LineModel, a: LineActions) => {
  const { client, pre, lists, err, tick, form, bare, ctx, insp, shown, loads, projects, candidates, first, stats } = m
  const { openTicket, setUp, setTick, setCtx, setInsp, act, row } = a
  const pOf = new Map<FactoryItem, FactoryProject>()
  for (const p of projects) for (const i of p.items) if (bare !== `${p.host}/${p.id}` || unowned(i)) pOf.set(i, p)
  const on = [...pOf.keys()],
    rel = candidateOf(on), // the release candidates' runs: out of their lanes, joined under their project's row
    secs = sectionsOf(
      on.filter((i) => !rel.includes(i)),
      projects.flatMap((p) => p.items),
      projects.flatMap((p) => p.mergeQueue ?? []),
    ),
    lane = secs.flatMap((x) => x.rows),
    // each section's rows as drawn: a follow-up under its parent, in its parent's section (across, the TUI's)
    drawn = new Map(secs.map((x) => [x.lane, nestOf(x.rows, lane, true, true)])),
    shelf = shelfOf(on)
  const band = projects.some((p) => p.halted && ageOf('flash', `${p.host}/${p.id}`) < FLASH_MS)
  // the held section's note: each project's merge queue, named when the line shows more than one
  const merges = projects
    .filter((p) => p.mergeQueue?.length)
    .map((p) => `${projects.length > 1 ? `${p.name}: ` : ''}${mergeLine(p.mergeQueue!)}`)
    .join(' · ')
  return (
    <>
      <div className="fac-frame">
        {hostBoard(shown, projects, loads, stats, (host, key) =>
          act(client.call(host, 'factory.providerResume', { key })),
        )}
        <div
          className="fac-listw"
          data-band={band || undefined}
        >
          <div className="fac-body fac-list">
            {form && (
              <EnqueueForm
                client={client}
                pre={pre}
                lists={lists}
                setUp={setUp}
                done={() => setTick((n) => n + 1)}
              />
            )}
            {err && (
              <div
                className="err small"
                role="alert"
              >
                {err}
              </div>
            )}
            {shown.length > 0 && !first && (
              <div className="sec fac-setup">
                <Empty>{t('factory.empty')}</Empty>
                {candidates.map(({ host, p }) => (
                  <div
                    key={`${host}/${p.id}`}
                    className="wsb-h"
                  >
                    <b>{p.name}</b>
                    <span className="dim">{host}</span>
                    <span className="grow" />
                    {!isRemote && (
                      <button
                        className="sm"
                        onClick={() => setUp(host, p.id)}
                      >
                        {t('factory.setUp')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {projects.map((p) => {
              const runs = rel.filter((i) => pOf.get(i) === p)
              return (
                <Fragment key={`${p.host}/${p.id}`}>
                  {releaseRow(p, client, act, () => setInsp(`rel:${p.host}/${p.id}`), insp === `rel:${p.host}/${p.id}`)}
                  {runs.length > 0 && (
                    <div
                      className="fac-q fac-relg"
                      data-joined={p.id}
                    >
                      {runs.map((i) => row(p, i))}
                    </div>
                  )}
                </Fragment>
              )
            })}
            {projects.length > 0 && (
              <div className="fac-q">
                {secs.map((x) => (
                  <div
                    key={x.lane}
                    className="fac-lane"
                  >
                    <div
                      className="fac-sec"
                      data-sec={x.lane}
                    >
                      <span className="lbl">
                        {x.lane === 'queued' || x.lane === 'held'
                          ? `${t(`factory.sec.${x.lane}`)} · ${t(`factory.secSub.${x.lane}`)}`
                          : t(`factory.sec.${x.lane}`)}
                      </span>
                      <span className="n">{drawn.get(x.lane)!.length || ''}</span>
                      {x.note && (
                        <span className="q">
                          {'· '}
                          {x.note === 'merge'
                            ? t('factory.sec.mergeNote', { q: merges })
                            : t(x.note === 'blocked' ? 'factory.sec.blockedNote' : 'factory.sec.dragNote')}
                        </span>
                      )}
                    </div>
                    {drawn.get(x.lane)!.map(({ i, depth }) => row(pOf.get(i)!, i, x.compact, depth))}
                  </div>
                ))}
              </div>
            )}
            {projects.map((p) => {
              const origin = state.hosts.find((h) => h.name === p.host)?.projects.find((x) => x.id === p.id)?.origin,
                tl = origin ? state.tickets.get(origin) : undefined,
                backlog = backlogOf(tl?.tickets ?? [], p.items)
              return (
                backlog.of > 0 && (
                  <div
                    key={`${p.host}/${p.id}`}
                    className="fac-backlog"
                    data-backlog={p.id}
                  >
                    <div className="fac-sech">
                      {projects.length > 1 && `${p.name} · `}
                      {t('work.col.backlog')} · {t('factory.backlogOf', { of: backlog.of, n: backlog.rows.length })}
                    </div>
                    {backlog.rows.map((x) => (
                      <button
                        key={x.key}
                        className="fac-blrow"
                        data-key={x.key}
                        disabled={!openTicket}
                        onClick={() => openTicket?.(x.key)}
                      >
                        <span className="mono">{x.key}</span>
                        <span className="grow">{x.title}</span>
                        <span className="dim">{ago(Date.now() - Date.parse(x.createdAt ?? x.updatedAt))}</span>
                      </button>
                    ))}
                  </div>
                )
              )
            })}
            {projects.map((p) => (
              <details
                key={`${p.host}/${p.id}`}
                className="fac-proj"
                data-project={p.id}
              >
                <summary>
                  {p.name} · {p.host}
                </summary>
                {p.config && <div className="dim small fac-metrics">{summary(p.config)}</div>}
                {p.metrics && <div className="dim small fac-metrics">{outcomes(p.metrics)}</div>}
                {p.metrics?.kinds?.length ? <div className="dim small fac-metrics">{kindsLine(p.metrics)}</div> : null}
                {p.route?.kinds.length ? (
                  <div
                    className="dim small fac-metrics"
                    data-route
                  >
                    {routeLine(p.route)}
                  </div>
                ) : null}
                {p.metrics?.watchUsd ? (
                  <div className="dim small fac-metrics">
                    {t('factory.watchUsd', { usd: `$${p.metrics.watchUsd.toFixed(3)}` })}
                  </div>
                ) : null}
                {p.config && !p.items.length && <Empty>{t('factory.lineEmpty')}</Empty>}
                {p.config && (
                  <Lessons
                    client={client}
                    host={p.host}
                    project={p.id}
                    tick={tick}
                    act={act}
                  />
                )}
                {p.log.length + p.events.length > 0 && (
                  <details className="fac-log">
                    <summary className="dim small">{t('factory.log')}</summary>
                    {journal(p.log, p.events)
                      .slice(-50)
                      .reverse()
                      .map((w) => (
                        // oldest first: the newest 50, newest first; a segment's role is its colour class
                        <div
                          key={w.id}
                          className="small mono"
                        >
                          <span className="dim">{fmtTime(w.at)}</span> {w.key}{' '}
                          {w.segs.map(([s, role], n) => (
                            <span
                              key={n}
                              className={role === 'text' ? undefined : role}
                            >
                              {s}
                            </span>
                          ))}
                        </div>
                      ))}
                  </details>
                )}
              </details>
            ))}
          </div>
        </div>
        <aside className="fac-right">
          <WaysIn projects={projects} />
          <div
            className="fac-box fac-shelf"
            data-shelf
          >
            <span className="lbl">
              {t('factory.shelf')}
              {shelf.of ? ` · ${shelf.of}` : ''}
            </span>
            {shelf.rows.map((i) => shelfRow(pOf.get(i)!, i, m, a))}
          </div>
          <div
            className="fac-box fac-keys"
            data-legend-box
            tabIndex={-1}
          >
            <span className="lbl">{t('factory.legend.title')}</span>
            {legendBody()}
          </div>
        </aside>
      </div>
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
      {projects.flatMap((p) =>
        insp === `rel:${p.host}/${p.id}`
          ? [
              <ReleaseInspect
                key={insp}
                p={p}
                acts={
                  p.signoff
                    ? [
                        {
                          label: t('factory.signoff', { sha: short(p.signoff) }),
                          title: p.signoff,
                          act: () =>
                            act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! })),
                        },
                      ]
                    : []
                }
                close={() => setInsp('')}
              />,
            ]
          : p.items
              .filter((i) => `${p.host}/${p.id}/${i.key}` === insp)
              .map((i) => (
                <Inspect
                  key={insp}
                  client={client}
                  p={p}
                  i={i}
                  model={a.chatOf(p.host, i)?.model}
                  acts={rowActs(p, i, m, a).acts}
                  close={() => setInsp('')}
                />
              )),
      )}
    </>
  )
}

// A done shelf's line (shelfLine): its key, what it put out, how it ended; a click its inspector, its acts (a held
// document's escape, an escaped run's settle) on right-click or ⋯ (always shown on a phone), the escape's reason
// under it while told.
function shelfRow(p: FactoryProject, i: FactoryItem, m: LineModel, a: LineActions) {
  const { k, items } = rowActs(p, i, m, a),
    l = shelfLine(i)
  return (
    <Fragment key={k}>
      <div
        className={`sh${m.insp === k || m.ctx?.k === k ? ' sel' : ''}`}
        data-key={i.key}
        data-state={i.state}
        data-inspect={k}
        onMouseDown={(e) => e.button === 2 && e.preventDefault()}
        onContextMenu={(e) => (e.preventDefault(), a.setCtx({ at: { x: e.clientX, y: e.clientY }, items: items(), k }))}
      >
        <button
          className="sh-open"
          aria-haspopup="dialog"
          aria-expanded={m.insp === k}
          onClick={() => a.setInsp(m.insp === k ? '' : k)}
        >
          <span className="key">{i.key}</span>
          <span className="o">{l.out}</span>
          <span className={`r ${l.role}`}>{l.end}</span>
        </button>
        <IconButton
          icon="more"
          className="dots reveal"
          label={t('menu.more')}
          onClick={(e) => a.setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items(), k })}
        />
      </div>
      {m.escaping.k === k && escapeForm(p, i, m, a)}
    </Fragment>
  )
}

// A row's path: the steps it passed (pathOf, the current one aside: standing() says it), each its agent in its colour,
// the newest at the right edge; then, where it stands now (nowOf): its build, its agent and ⏸ or ? you; the current
// inspection's criteria one by one, its reviewer and the fallback; or its merge's or release's facts as a scale. A
// rework's step starts with ↺, its arc (loopOf) dashed under the steps from where it went back, measured after layout.
function Path({ p, i }: { p: FactoryProject; i: FactoryItem }) {
  const path = pathOf(i, p.log),
    steps = path.filter((s) => !isCurrent(s)),
    cur = path.find(isCurrent)
  const wait = i.state === 'pr' ? i.mergeWait : i.state === 'merged' ? i.releaseWait : null
  const facts = wait ? factsOf(wait, i.state === 'pr' ? MERGE_FACTS : RELEASE_FACTS) : []
  const human = facts.some((f) => f.mark === 'c' && HUMAN_FACTS.includes(f.id))
  const w = nowOf(i, Date.now())
  // motion (motion.ts): the newest step enters; a station worked on (no wait, no question, its line on) a pass; its
  // scale changed: a beam over it, the glyphs that did pop; a check just started on its host: its last step pulses
  const k = `${p.host}/${p.id}/${i.key}`,
    stamp = ageOf('step', k) < STAMP_MS,
    pass = !w?.mark && !p.halted && !p.paused ? true : undefined,
    beam = ageOf('beam', k) < STAMP_MS ? true : undefined,
    lit = beam ? litOf(k) : [],
    pulse = i.state === 'claimed' && pulsing(p.host)
  const who = w && (
    <>
      {w.agent && <Agent a={w.agent} />}
      {w.mark === 'wait' && <span title={t('factory.path.waitTip', { at: fmtTime(i.waitUntil!) })}> {WAIT_GLYPH}</span>}
      {w.mark === 'ask' && <b className="you"> ? {t('factory.path.you')}</b>}
      {w.fallback && <span className="badge fac-halted">{t('factory.fallback', { agent: w.fallback })}</span>}
    </>
  )
  const back = (s?: Station) =>
    s?.back && (
      <span
        className={`fac-back ${REWORK_ROLE[s.back.kind]}`}
        title={[t(`factory.path.back.${s.back.kind}`), s.back.why].filter(Boolean).join(' · ')}
      >
        {`${REWORK_GLYPH} `}
      </span>
    )
  const now =
    i.state === 'working' && (w?.agent || w?.mark) ? (
      <span
        className={`fac-st cur${stamp ? ' enter' : ''}`}
        data-now
        data-pass={pass}
      >
        {back(cur)}
        {t('page.st.run', { n: i.run })}
        {who}
      </span>
    ) : i.state === 'reviewing' ? (
      <span
        className={`fac-st cur${stamp ? ' enter' : ''}`}
        data-crits
        data-pass={pass}
        data-beam={beam}
      >
        {back(cur)}
        {t('page.st.review')}{' '}
        {critsOf(i.prompt, i.verdict).map((c, n) => (
          <span
            key={n}
            className={`fac-crit ${c.mark}${lit.includes(n) ? ' lit' : ''}`}
            title={c.text}
          >
            {CRITERION_LOOK[c.mark].glyph}
          </span>
        ))}
        {who}
      </span>
    ) : facts.length > 0 ? (
      <span
        className={`fac-st cur${human ? ' hu' : ''}${stamp ? ' enter' : ''}`}
        title={wait ?? undefined}
        data-facts={i.state}
        data-beam={beam}
      >
        {back(cur)}
        {t(i.state === 'pr' ? 'page.st.merge' : 'factory.rel.release')}{' '}
        <Facts
          facts={facts}
          lit={lit}
        />
      </span>
    ) : null
  const shown = now && cur ? [...steps, cur] : steps
  const loops = shown.flatMap((s, n) => {
    const at = loopOf(shown, n)
    return at == null ? [] : [{ at, to: n - 1, role: REWORK_ROLE[s.back!.kind] }]
  })
  const box = useRef<HTMLDivElement>(null)
  const [arcs, setArcs] = useState<{ left: number; width: number; role: string; to: number }[]>([])
  useLayoutEffect(() => {
    const els = box.current ? [...box.current.querySelectorAll<HTMLElement>(':scope > .fac-st')] : []
    const mid = (n: number) => (els[n] ? els[n].offsetLeft + els[n].offsetWidth / 2 : 0)
    const next = loops.map((l) => ({ left: mid(l.at), width: mid(l.to) - mid(l.at), role: l.role, to: l.to }))
    setArcs((a) => (JSON.stringify(a) === JSON.stringify(next) ? a : next))
  })
  return (
    <div
      className="fac-sts"
      ref={box}
    >
      {steps.map((s, n) => (
        <span
          key={n}
          className={`fac-st${s.mark === 'x' ? ' bad' : ''}${!now && n === steps.length - 1 ? `${stamp ? ' enter' : ''}${pulse ? ' pulse' : ''}` : ''}`}
          title={s.reason ?? undefined}
        >
          {back(s)}
          {pathText(s)}
          {s.agent && <Agent a={s.agent} />}
        </span>
      ))}
      {now}
      {arcs.map((a, n) => (
        <i
          key={n}
          className={`fac-loop ${a.role}${stamp && a.to === shown.length - 2 ? ' enter' : ''}`}
          style={{ left: a.left, width: a.width }}
        />
      ))}
    </div>
  )
}
// An agent's name in its colour, after a step's text.
const Agent = ({ a }: { a: AgentKind }) => <span className={`agent-glyph a-${a}`}>{` ${a}`}</span>

// Its first field takes the focus as it opens (a stable ref: called on mount, not on each render).
const focusFirst = (el: HTMLElement | null) =>
  (el?.querySelector<HTMLElement>('input, textarea, select') ?? el?.querySelector<HTMLElement>('button'))?.focus()
