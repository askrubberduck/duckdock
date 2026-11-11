/** @jsxImportSource react */
// Factory › Line: each project's queue, one row per ticket (lane.ts) with its acts, the strips over it and the
// project's outcomes, lessons and log.
import { Fragment, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type JSX } from 'react'

import { decisionValue } from '../client/factory-keys.ts'
import { logLine } from '../client/factory-log.ts'
import {
  acceptable,
  backlogOf,
  candidateOf,
  epicOf,
  escapable,
  headOf,
  laneOf,
  classable,
  classNames,
  critsOf,
  factsOf,
  haltText,
  HUMAN_FACTS,
  MERGE_FACTS,
  nestOf,
  nowOf,
  pathOf,
  isCurrent,
  loopOf,
  type Station,
  pathText,
  queueIn,
  RELEASE_FACTS,
  sectionsOf,
  mergeLine,
  shelfOf,
  short,
  stagesOf,
  standing,
  titleOf,
  unowned,
  unownedOf,
} from '../client/lane.ts'
import { CRITERION_LOOK, fmtTime, PROBE, providerOut, REWORK_GLYPH, REWORK_ROLE, WAIT_GLYPH } from '../client/look.ts'
import { decisionModels } from '../client/models.ts'
import { ageOf, FLASH_MS, litOf, MOTION_MS, STAMP_MS } from '../client/motion.ts'
import { ago, state } from '../client/store.ts'
import { pulsing, type Loads } from '../client/system.ts'
import { t } from '../i18n/index.ts'
import {
  type AgentKind,
  RUNNING,
  type FactoryItem,
  type Project,
  type Result,
  type Session,
  type SessionId,
} from '../protocol.ts'
import { Spent, StatePip } from './chat-cards.tsx'
import { Facts, hostBoard, releaseRow } from './factory-board.tsx'
import { EnqueueForm } from './factory-enqueue.tsx'
import { Inspect } from './factory-inspect.tsx'
import { Lessons } from './factory-lessons.tsx'
import type { NeedEntry } from './factory-needs.tsx'
import {
  viewTip,
  openView,
  Kind,
  Cls,
  sameFamily,
  summary,
  outcomes,
  kindsLine,
  routeLine,
  WaysIn,
  Stages,
  type FactoryProject,
} from './factory-parts.tsx'
import type { Enqueue, FactoryView, Lists, SetUp } from './factory.tsx'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { loadout } from './models.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Chip, Menu, type Anchor, type MenuItems } from './ui/menu.tsx'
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
  insp: { at: Anchor; k: string } | null // the row whose inspector is open, its k
  typesafe: Record<string, string | undefined>
  shown: [string, Result<'factory.list'>][]
  loads: Loads
  projects: FactoryProject[]
  candidates: { host: string; p: Project }[]
  first: FactoryProject | undefined
  inbox: NeedEntry[]
  needK: Set<string>
  gateK: Set<string>
  banner: string // the stopped line's (andon), '' while it runs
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
  setInsp: Dispatch<SetStateAction<{ at: Anchor; k: string } | null>>
  act: (p: Promise<unknown>) => Promise<void>
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  row: (p: FactoryProject, i: FactoryItem, compact?: boolean, depth?: number) => JSX.Element
}

// A row of the queue: its title opens the ticket page (a proposal, no ticket yet: the Gate); Answer opens its Needs
// you entry under it, answered in place (the same call: gone everywhere). A queued row drags to a new place in its
// project's queue (factory.rank): dropped on another's top half, before it; on its bottom half, before the next one.
// A compact row (queued, blocked: sectionsOf; the done shelf) is one line, its path off, the release it shipped in there.
// depth: a follow-up's under its parent (nestOf), └ in its key cell. Its key opens its inspector (its menu too). A row
// with its entry, its menu or its inspector open is ringed.
export const lineRow = (
  p: FactoryProject,
  i: FactoryItem,
  { client, answering, escaping, drag, inbox, needK, gateK, ctx, insp }: LineModel,
  { go, openChat, openTicket, setGsel, setAnswering, setEscaping, setDrag, setCtx, setInsp, act, chatOf }: LineActions,
  compact = false,
  depth = 0,
) => {
  const k = `${p.host}/${p.id}/${i.key}`,
    pk = `${p.host}/${p.id}/`,
    queued = i.state === 'queued' && !i.blocked,
    dragged = drag.startsWith(pk) ? drag.slice(pk.length) : '',
    target = queued && !!dragged && dragged !== i.key,
    s = standing(i, p.items, p.config),
    link = url(i.reason),
    open = answering === k && inbox.find((x) => x.k === k),
    stages = compact ? null : stagesOf(p.decisions, i)
  const opens = gateK.has(k) ? () => (setGsel(k), go('gate')) : openTicket && (() => openTicket(i.key))
  const call =
    (
      m: 'factory.gate' | 'factory.stop' | 'factory.accept' | 'factory.resolve' | 'factory.settle' | 'factory.class',
      rest: object = {},
    ) =>
    () =>
      act(client.call(p.host, m, { project: p.id, key: i.key, ...rest } as never))
  const chat = chatOf(p.host, i)
  // The row's acts, all in its menu (right-click or ⋯); the first one with attr is its button too, primary unless quiet.
  const acts: {
    label: string
    act: () => unknown
    attr?: Record<string, string | boolean>
    quiet?: boolean
    title?: string
    danger?: boolean
    disabled?: boolean
  }[] = [
    ...(needK.has(k)
      ? [
          {
            label: t('factory.lane.answer'),
            act: () => setAnswering(open ? '' : k),
            attr: { 'aria-expanded': !!open },
          },
        ]
      : []),
    ...(gateK.has(k) && !i.writes
      ? [{ label: t('factory.enqueue'), act: call('factory.gate', { verdict: 'go' }), attr: { 'data-go': i.key } }]
      : []), // a write batch: its rows are the Gate's
    ...(acceptable(i, p.config)
      ? [
          {
            label: t('factory.accept.sha', { sha: short(i.sha!) }),
            title: i.sha!,
            act: call('factory.accept', { verdict: 'accept' }),
            attr: {},
          },
        ]
      : []),
    ...(RUNNING.includes(i.state)
      ? [{ label: t('factory.stop'), act: call('factory.stop'), attr: {}, quiet: true }]
      : []),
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
            act: () => setEscaping(escaping.k === k ? { k: '', why: '' } : { k, why: '' }),
          },
        ]
      : []),
  ]
  const inline = acts[0]?.attr ? acts[0] : undefined
  const goes = [
    ...(opens ? [{ label: t('work.menu.openTicket'), act: opens }] : []),
    ...(chat ? [{ label: t('work.openChat'), act: () => openChat(p.host, chat) }] : []),
  ]
  // Inspect: from the row's key, focused (the closing menu's row is gone), as a click on it
  const inspect = () => {
    const key = globalThis.document?.querySelector<HTMLElement>(`[data-inspect="${CSS.escape(k)}"]`)
    key?.focus()
    setInsp({ at: key?.getBoundingClientRect() ?? { x: 0, y: 0 }, k })
  }
  const items = (): MenuItems => [
    ...acts.map(({ label, title, danger, disabled, act }) => ({ label, title, danger, disabled, act })),
    ...(acts.length ? [null] : []),
    { label: t('factory.insp.open'), act: inspect },
    ...goes,
  ]
  return (
    <Fragment key={i.key}>
      <tr
        className={[
          s.tone,
          compact && 'compact',
          drag === k && 'dragging',
          target && 'drop-ok',
          (open || ctx?.k === k || insp?.k === k) && 'sel',
          ageOf('flash', k) < FLASH_MS && 'fac-flash',
          ageOf('join', k) < STAMP_MS * 2 && 'fac-joining',
        ]
          .filter(Boolean)
          .join(' ')}
        data-key={i.key}
        data-state={i.state}
        data-lane={laneOf(i)}
        // the belt under its path while it is built: no wait, no question, its line on (motion.ts)
        data-belt={i.state === 'working' && !nowOf(i, Date.now())?.mark && !p.halted && !p.paused ? true : undefined}
        draggable={queued}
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
        <td
          className="mono"
          title={queued ? t('factory.dragHint') : undefined}
        >
          {depth > 0 && (
            <span
              className="dim"
              style={{ paddingLeft: (depth - 1) * 12 }}
            >
              {'└ '}
            </span>
          )}
          <button
            className="fac-open mono"
            aria-haspopup="dialog"
            aria-expanded={insp?.k === k}
            data-inspect={k}
            onClick={(e) => setInsp(insp?.k === k ? null : { at: e.currentTarget.getBoundingClientRect(), k })}
          >
            {i.key}
            {i.run > 1 ? <span className="dim">#{i.run}</span> : null}
          </button>
        </td>
        <td>
          {i.kind !== 'code' && (
            <>
              <Kind i={i} />{' '}
            </>
          )}
          {i.class && (
            <>
              <Cls i={i} />{' '}
            </>
          )}
          {opens ? (
            <button
              className="fac-open"
              onClick={opens}
            >
              {titleOf(i)}
            </button>
          ) : (
            titleOf(i)
          )}
          {i.parent && <span className="dim"> · {epicOf(i)}</span>}
        </td>
        <td>
          {compact ? (
            i.release && <span className="mono dim">{i.release}</span>
          ) : (
            <Path
              p={p}
              i={i}
            />
          )}
        </td>
        <td title={s.text}>
          <StatePip state={i.state} /> <span className={`fac-why ${s.tone}`}>{s.text}</span>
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
        </td>
        <td>
          {i.turns || i.costUsd ? (
            <Spent
              turns={i.turns}
              cost={i.costUsd}
            />
          ) : (
            <span className="spent">—</span>
          )}
        </td>
        <td className="fac-rowacts">
          {inline && (
            <button
              className={inline.quiet ? 'sm' : 'sm primary'}
              title={inline.title}
              {...inline.attr}
              onClick={inline.act}
            >
              {inline.label}
            </button>
          )}
          <IconButton
            icon="more"
            className="dots reveal"
            label={t('menu.more')}
            onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items(), k })}
          />
        </td>
      </tr>
      {stages && (stages.fast.length > 0 || stages.product) && (
        <tr
          className="fac-stages"
          data-stages={i.key}
        >
          <td colSpan={6}>
            <Stages
              s={stages}
              config={p.config}
              fresh={ageOf('decide', k) < MOTION_MS}
            />
          </td>
        </tr>
      )}
      {open && (
        <tr data-answer={i.key}>
          <td
            className="fac-ans"
            colSpan={6}
            {...open.attr}
          >
            {open.body()}
          </td>
        </tr>
      )}
      {escaping.k === k && (
        <tr data-escape={i.key}>
          <td
            className="fac-ans"
            colSpan={6}
          >
            <div className="fac-acts">
              <input
                aria-label={t('factory.escapeWhy')}
                placeholder={t('factory.escapeWhy')}
                value={escaping.why}
                onChange={(e) => setEscaping({ k, why: e.target.value })}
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
          </td>
        </tr>
      )}
    </Fragment>
  )
}

export const factoryLine = (
  {
    client,
    pre,
    lists,
    err,
    tick,
    form,
    bare,
    ctx,
    insp,
    typesafe,
    shown,
    loads,
    projects,
    candidates,
    first,
    banner,
  }: LineModel,
  { openTicket, setUp, setTick, setBare, setCtx, setInsp, act, row }: LineActions,
) => (
  <>
    {banner && (
      <div
        className="fac-strip stop"
        data-andon
      >
        {banner}
      </div>
    )}
    {shown.flatMap(([host, r]) =>
      r.providers.map((x) => (
        <div
          key={`${host}/${x.key}`}
          className="fac-strip"
          data-provider={x.key}
        >
          <span className={`mark ${providerOut(x).role}`} />
          <span>{providerOut(x).text}</span>
          {providerOut(x).probes > 0 && (
            <span
              className="fac-probes"
              data-probes
              title={x.reason}
            >
              {/* the newest probe's mark: in as it failed (motion.ts probe) */}
              {ageOf('probe', `${host}/${x.key}`) < STAMP_MS ? (
                <>
                  {PROBE.repeat(providerOut(x).probes - 1)}
                  <span className="enter">{PROBE}</span>
                </>
              ) : (
                PROBE.repeat(providerOut(x).probes)
              )}
            </span>
          )}
          <span className="grow" />
          <button
            className="sm"
            onClick={() => act(client.call(host, 'factory.providerResume', { key: x.key }))}
          >
            {t('factory.providerResume')}
          </button>
        </div>
      )),
    )}
    {projects
      .filter((p) => p.halted || p.paused)
      .map((p) => (
        <div
          key={`${p.host}/${p.id}`}
          className={`fac-strip${ageOf('flash', `${p.host}/${p.id}`) < FLASH_MS ? ' fac-flash' : ''}`}
        >
          <span className="mark" />
          <span>
            <b>{p.name}:</b>{' '}
            {[p.halted && `${t('factory.halted')} · ${haltText(p.halted)}`, p.paused && t('factory.paused')]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span className="grow" />
          {p.paused && (
            <button
              className="sm"
              onClick={() => act(client.call(p.host, 'factory.resume', { project: p.id }))}
            >
              {t('factory.resumeAuto')}
            </button>
          )}
          {p.halted && (
            <button
              className="sm"
              onClick={() => act(client.call(p.host, 'factory.halt', { project: p.id, on: false }))}
            >
              {t('factory.resume')}
            </button>
          )}
        </div>
      ))}
    <div className="fac-body">
      {hostBoard(shown, projects, loads, !!banner)}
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
      {projects.length > 0 && (
        <>
          {projects.map((p) => {
            const pk = `${p.host}/${p.id}`,
              un = unownedOf(p.items),
              on = p.items.filter((i) => bare !== pk || unowned(i)),
              rel = candidateOf(on), // the release candidate's runs: out of their lanes, joined under its row
              secs = sectionsOf(
                on.filter((i) => !rel.includes(i)),
                p.items,
                p.mergeQueue,
              ),
              lane = secs.flatMap((x) => x.rows),
              shelf = shelfOf(on),
              origin = state.hosts.find((h) => h.name === p.host)?.projects.find((x) => x.id === p.id)?.origin,
              tl = origin ? state.tickets.get(origin) : undefined,
              backlog = backlogOf(tl?.tickets ?? [], p.items),
              hd = p.config && headOf(p.items, p.config)
            return (
              <div
                key={`${p.host}/${p.id}`}
                className={`fac-queue${p.halted ? ' andon' : ''}`}
                data-band={(p.halted && ageOf('flash', pk) < FLASH_MS) || undefined}
                data-project={p.id}
              >
                <div className={`fac-qh${p.halted || p.paused ? ' stopped' : ''}`}>
                  <b>{p.name}</b>
                  <span className="dim small">{p.host}</span>
                  {hd ? (
                    <>
                      <span className="dim small">{hd.wip}</span>
                      <span
                        className="dim small"
                        data-week
                      >
                        {hd.week}
                      </span>
                    </>
                  ) : (
                    <span className="badge fac-halted">{t('factory.notSetUp')}</span>
                  )}
                  {un.n > 0 && (
                    <button
                      className="chip"
                      data-unowned
                      aria-pressed={bare === pk}
                      title={t('factory.unownedWhy')}
                      onClick={() => setBare(bare === pk ? '' : pk)}
                    >
                      {t('factory.unowned', un)}
                    </button>
                  )}
                  {p.metrics?.usdPerKept != null && (
                    <span className="dim small">
                      {t('factory.usdPerKept', { usd: `$${p.metrics.usdPerKept.toFixed(2)}` })}
                    </span>
                  )}
                  {p.halted && <span className="badge fac-halted">{t('factory.halted')}</span>}
                  {p.paused && <span className="badge fac-halted">{t('factory.paused')}</span>}
                  {p.config
                    && (['watch', 'decide'] as const).map((k) => (
                      <Fragment key={k}>
                        {isRemote ? ( // a paired device may not write settings (REMOTE_METHODS): the model shown, not picked
                          <span className="dim small">
                            {t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')}{' '}
                            {
                              decisionModels(loadout(), p.config![k]?.model, typesafe[p.host]).find(
                                (o) => o.value === (p.config![k]?.model ?? ''),
                              )?.label
                            }
                          </span>
                        ) : (
                          <Chip
                            prefix={`${t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')} `}
                            title={t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')}
                            value={p.config![k]?.model ?? ''}
                            options={decisionModels(loadout(), p.config![k]?.model, typesafe[p.host])}
                            onChange={(model) =>
                              act(
                                client.call(p.host, 'settings.setLocal', {
                                  project: p.id,
                                  patch: { factory: { [k]: { model: decisionValue(false, model) } } },
                                }),
                              )
                            }
                          />
                        )}
                        {k === 'watch' && p.admission && (
                          <span
                            className={`badge${p.admission.admitted ? '' : ' fac-halted'}`}
                            data-admitted={p.admission.admitted}
                          >
                            {p.admission.admitted
                              ? t('factory.admitted', { agree: p.admission.eval!.agree, n: p.admission.eval!.n })
                              : t('factory.shadow')}
                          </span>
                        )}
                      </Fragment>
                    ))}
                  {sameFamily(p.config) && <span className="badge fac-halted">{t('factory.sameFamily')}</span>}
                  <span className="grow" />
                  {!p.halted && (
                    <button
                      className="sm"
                      onClick={() => act(client.call(p.host, 'factory.halt', { project: p.id, on: true }))}
                    >
                      {t('factory.halt')}
                    </button>
                  )}
                  {!isRemote && (
                    <IconButton
                      icon="settings"
                      label={t('factory.settings')}
                      onClick={() => setUp(p.host, p.id)}
                    />
                  )}
                </div>
                {releaseRow(p, client, act)}
                {(shelf.of > 0 || rel.length > 0 || secs.some((x) => x.rows.length)) && (
                  <table className="fac-q">
                    <colgroup>
                      <col style={{ width: 96 }} />
                      <col />
                      <col style={{ width: '28%' }} />
                      <col />
                      <col style={{ width: 120 }} />
                      <col style={{ width: 196 }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>{t('factory.lane.ticket')}</th>
                        <th>{t('factory.lane.task')}</th>
                        <th>{t('factory.lane.path')}</th>
                        <th>{t('factory.lane.where')}</th>
                        <th>$</th>
                        <th />
                      </tr>
                    </thead>
                    {rel.length > 0 && (
                      <tbody
                        className="fac-relg"
                        data-joined
                      >
                        {rel.map((i) => row(p, i))}
                      </tbody>
                    )}
                    {secs.map((x) => (
                      <tbody key={x.lane}>
                        <tr
                          className="fac-sec"
                          data-sec={x.lane}
                        >
                          <th colSpan={6}>
                            {[
                              t(`factory.sec.${x.lane}`),
                              x.rows.length,
                              x.note
                                && (x.note === 'merge'
                                  ? t('factory.sec.mergeNote', { q: mergeLine(p.mergeQueue ?? []) })
                                  : t(x.note === 'blocked' ? 'factory.sec.blockedNote' : 'factory.sec.dragNote')),
                            ]
                              .filter((v) => v !== undefined)
                              .join(' · ')}
                          </th>
                        </tr>
                        {nestOf(x.rows, lane, true).map(({ i, depth }) => row(p, i, x.compact, depth))}
                      </tbody>
                    ))}
                    {shelf.of > 0 && (
                      <tbody>
                        <tr
                          className="fac-sec"
                          data-sec="done"
                        >
                          <th colSpan={6}>
                            {t('factory.shelf')} · {shelf.of}
                          </th>
                        </tr>
                        {shelf.rows.map((i) => row(p, i, true))}
                      </tbody>
                    )}
                  </table>
                )}
                {backlog.of > 0 && (
                  <div
                    className="fac-backlog"
                    data-backlog
                  >
                    <div className="fac-sech">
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
                )}
              </div>
            )
          })}
          {projects.map((p) => (
            <div
              key={`${p.host}/${p.id}`}
              className="sec fac-proj"
            >
              <h4>
                {p.name} · {p.host}
              </h4>
              {p.config && <div className="dim small fac-metrics">{summary(p.config)}</div>}
              {p.config && (
                <WaysIn
                  items={p.items}
                  config={p.config}
                  week={p.week}
                />
              )}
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
              {p.log.length > 0 && (
                <details className="fac-log">
                  <summary className="dim small">{t('factory.log')}</summary>
                  {p.log
                    .slice(-50)
                    .reverse()
                    .map((l) => {
                      // oldest first from hostd: the newest 50, newest first; a segment's role is its colour class
                      const w = logLine(l)
                      return (
                        <div
                          key={`${l.key}/${l.run}/${l.ts}/${l.to}`}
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
                      )
                    })}
                </details>
              )}
            </div>
          ))}
        </>
      )}
    </div>
    {ctx && (
      <Menu
        anchor={ctx.at}
        items={ctx.items}
        close={() => setCtx(null)}
      />
    )}
    {insp
      && projects.flatMap((p) =>
        p.items
          .filter((i) => `${p.host}/${p.id}/${i.key}` === insp.k)
          .map((i) => (
            <Inspect
              key={insp.k}
              client={client}
              p={p}
              i={i}
              at={insp.at}
              close={() => setInsp(null)}
            />
          )),
      )}
  </>
)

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

const url = (s: string | null) => (s && /^https:\/\/\S+$/.test(s) ? s : undefined)
