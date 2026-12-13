/** @jsxImportSource react */
// Models: the loadout (app-wide slots, Settings › Default models), the one model menu of the composer and
// the chat header, and the full picker. Listings (agent.models) and host.status are fetched on first need
// per host (and agent) and kept (host.status until a refresh); a slot a host cannot run is shown greyed with the reason.
import { Fragment, useEffect, useRef, useState } from 'react'

import { AGENT_NAME } from '../client/look.ts'
import {
  agentGap,
  configLabel,
  configOf,
  gateClaude,
  gateHead,
  MAX_SLOTS,
  listedName,
  modelLabel,
  same,
  slotOf,
  unavailable,
  type Slot,
} from '../client/models.ts'
import type { BrowserProfile, Lab, Links, OpenLinks, PrefLang } from '../client/prefs.ts'
import { loadModels, needStatus, peekModels, peekStatus, useUp } from '../client/scope.ts'
import { changed, notify, msg, notifyError } from '../client/store.ts'
import type { Client, HostState, SelfUpdate } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type GateConfig, type ModelInfo, type ProjectId } from '../protocol.ts'
import { ALT, imeKey, MAC } from './keys.ts'
import { applyLang } from './prefs.ts'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, Popover, Seg, type MenuItems } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

type Call = Client['call']
export { handOff, MAX_SLOTS, nextEffort, switchBy, windowLabel, type Slot } from '../client/models.ts'

// The loadout lives in serve's prefs file (client/prefs.ts), shared with the TUI; serve sends it on connect and
// on every change; none set: empty.
let shared: Slot[] | undefined
let save = (_: Slot[]) => {}
export const loadout = (): Slot[] => shared ?? []
export function setLoadout(l: Slot[]) {
  shared = l.slice(0, MAX_SLOTS)
  changed()
  save(shared)
}
// Settings › General's language, tips, links and browser through the host, in the same file (serve sends them with the
// loadout, and the browsers installed on its machine).
type LinksState = {
  lang: PrefLang
  tips: boolean // a tip under the working line
  openLinks: OpenLinks
  openGitLinks: OpenLinks
  hostBrowser?: string
  browserProfile: BrowserProfile
  labs: Lab[]
  off: string[] // the hosts turned off (Settings › Hosts lists them)
  groupSteps: boolean
  steer: boolean
  dockCopy?: boolean // a moved panel's copy of dock.json: the shared settings are read-only
  browsers: { id: string; name: string }[]
  version?: string
  prefsFile?: string
  term?: boolean // this paired device may open terminals
  update?: SelfUpdate | null // a newer duckdock, serve's check
}
let links: LinksState = {
  lang: 'auto',
  tips: true,
  openLinks: 'ask',
  openGitLinks: 'ask',
  browserProfile: 'host',
  labs: [],
  off: [],
  groupSteps: true,
  steer: true,
  browsers: [],
}
let saveLinks = (_: Links) => {}
export const openLinks = () => links.openLinks
export const openGitLinks = () => links.openGitLinks
export const hostBrowsing = () => links
export const lab = (id: Lab) => links.labs.includes(id)
// Terminals are offered: always but on a paired device, there with its permission (serve refuses it anyway).
export const terminals = () => !isRemote || !!links.term
// Settings › Agents: a chat folds back-to-back steps (dock.json's).
export const groupSteps = () => links.groupSteps
// Settings › Agents: a send mid-turn goes into the running turn (dock.json's).
export const steers = () => links.steer
export const offHosts = () => links.off
export function setLinks(v: Links) {
  links = { ...links, ...v }
  applyLang(links.lang)
  changed()
  saveLinks(v)
}
// langSet: the language that the file's lang resolves to changed (serve --remote's push phrase follows it, pushLang).
export function syncLoadout(
  client: Pick<Client, 'on'> & {
    setLoadout(l: Slot[]): Promise<unknown>
    setLinks?(v: Links): Promise<unknown>
  },
  langSet?: () => unknown,
) {
  save = (l) => void client.setLoadout(l).catch((e) => notify(t('loadout.notSaved', { err: msg(e) })))
  saveLinks = (v) => void client.setLinks?.(v).catch((e) => notifyError(e))
  return client.on((u) => {
    if (u.type !== 'loadout') return
    links = {
      lang: u.lang ?? 'auto',
      tips: u.tips ?? true,
      openLinks: u.openLinks ?? 'ask',
      openGitLinks: u.openGitLinks ?? 'ask',
      hostBrowser: u.hostBrowser,
      browserProfile: u.browserProfile ?? 'host',
      labs: u.labs ?? [],
      off: u.off ?? [],
      groupSteps: u.groupSteps ?? true,
      steer: u.steer ?? true,
      dockCopy: u.dockCopy,
      browsers: u.browsers ?? [],
      version: u.version,
      prefsFile: u.prefsFile,
      term: u.term,
      update: u.update,
    }
    shared = u.loadout
    const was = locale()
    applyLang(links.lang)
    if (locale() !== was) langSet?.()
    changed()
  })
}
// A slot dragged out of the slots row is removed; dragleave fires for children too, so the pointer decides.
export const outside = (r: { left: number; right: number; top: number; bottom: number }, x: number, y: number) =>
  x < r.left || x >= r.right || y < r.top || y >= r.bottom

// Loads what availability needs on host: its status and the listings of the loadout's agents (for project:
// the composer's workspace; Settings lists the home).
export function useAvailability(call: Call, host: string | undefined, on = true, project?: ProjectId) {
  const slots = loadout()
  const up = useUp(host)
  useEffect(() => {
    if (!host || !on) return
    needStatus(call, host)
    for (const a of new Set(slots.map((s) => s.agent))) loadModels(call, host, a, project)
  }, [host, on, up, project, slots.map((s) => s.agent).join()])
  return (s: Slot, keep?: AgentKind) =>
    host ? unavailable(s, host, peekStatus(host), peekModels(host, s.agent, project), keep) : null
}

const modelOf = (host: string, s: Pick<Slot, 'agent' | 'model'>, project?: ProjectId) =>
  peekModels(host, s.agent, project)?.models.find((m) => m.id === s.model)
const nameOf = (host: string, s: Pick<Slot, 'agent' | 'model'>, project?: ProjectId) =>
  listedName(peekModels(host, s.agent, project)?.models, s.model) ?? s.model
export const slotLabel = (host: string, s: Slot, project?: ProjectId) =>
  modelLabel(s, peekModels(host, s.agent, project)?.models)
// A slot's fast as sent: dropped where the host's listing says its model (no model: the default one) has none, or is
// not loaded yet; hostd would refuse it.
export const fastOf = (host: string, s: Slot, project?: ProjectId) =>
  !!s.fast && !!peekModels(host, s.agent, project)?.models.find((x) => (s.model ? x.id === s.model : x.isDefault))?.fast

// Effort submenu items for a model: default (what it resolves to), then its levels.
function effortItems(m: ModelInfo | undefined, effort: string, set: (e: string) => void): MenuItems {
  const levels = [...new Set([...(m?.efforts ?? []), ...(effort ? [effort] : [])])]
  return [
    {
      label: m?.defaultEffort ? t('models.defaultIs', { name: m.defaultEffort }) : t('common.default'),
      checked: !effort,
      act: () => set(''),
    },
    ...levels.map((e) => ({ label: e, checked: e === effort, act: () => set(e) })),
  ]
}
// An effort's word in the menu and the chip: "Med" for medium, else the agent's own word capitalised.
// '' (none set, and the model names no default): the agent picks, "Auto".
const effortWord = (e: string) =>
  !e ? t('models.effortAuto') : e === 'medium' ? 'Med' : e.charAt(0).toUpperCase() + e.slice(1)
// The agent's colour square before a model's name (the design's prov-dot).
const ProvDot = ({ agent, lg }: { agent: AgentKind; lg?: boolean }) => (
  <span className={`prov-dot ${agent}${lg ? ' lg' : ''}`} />
)

// The one model menu (the design's composer model picker): the working set (greyed where this host can't run a slot),
// search over every listed model, the current model's effort and fast. fixed: a running chat's agent; other agents'
// rows show disabled, with locked as the reason, or with handoff under "Other agents", picked as any (set opens a new
// chat on them).
// A settings pick (the factory's): agents limits the models listed; head, choices that are no agent's model (a gate's
// Off, TypeSafe) above them, one checked hides effort and fast; label: the chip's words for such a value.
type HeadItem = { id: string; label: string; checked: boolean; pick: () => void }
export function ModelMenu({
  call,
  host,
  project,
  value,
  set,
  fixed,
  locked,
  handoff,
  editLoadout,
  note,
  agents,
  head,
  label: own,
}: {
  call: Call
  host: string
  project?: ProjectId
  value: Slot
  set: (s: Slot) => void
  fixed?: AgentKind
  locked?: string
  handoff?: boolean
  editLoadout?: () => void
  note?: string
  agents?: readonly AgentKind[]
  head?: HeadItem[]
  label?: string
}) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const why = useAvailability(call, host, true, project)
  useEffect(() => loadModels(call, host, value.agent, project), [host, project, value.agent]) // the name, or what "default" resolves to
  const m =
    modelOf(host, value, project)
    ?? (value.model ? undefined : peekModels(host, value.agent, project)?.models.find((x) => x.isDefault))
  const effort = value.effort || m?.defaultEffort
  const st = peekStatus(host)
  const installed = AGENTS.filter(
    (a) => (!st || (st.tools[a] && (!st.agents[a].off || a === fixed))) && (!agents || agents.includes(a)),
  )
  return (
    <>
      <button
        type="button"
        className="btn ghost sm model-chip"
        title={note ?? t('models.model')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        {own === undefined ? (
          <>
            <ProvDot agent={value.agent} />
            <span className="ink trunc">
              {value.model ? nameOf(host, value, project) : (m?.name ?? t('common.default'))}
            </span>
            {[m?.efforts.length && ` · ${effortWord(effort ?? '')}`, value.fast && ` · ${t('models.fast')}`]
              .filter(Boolean)
              .join('')}
          </>
        ) : (
          <span className="ink trunc">{own}</span>
        )}
        {' ▾'}
      </button>
      {at && (
        <MenuPanel
          anchor={at}
          close={() => setAt(null)}
          {...{ call, host, project, value, set, fixed, locked, handoff, editLoadout, agents, head, why, installed, m }}
        />
      )}
    </>
  )
}

type Row = {
  id: string
  label: string
  slot?: Slot
  act?: () => void
  agent?: AgentKind
  on: boolean
  aside?: string
  kbd?: string
  off?: boolean
  group?: string
}
function MenuPanel({
  anchor,
  close,
  call,
  host,
  project,
  value,
  set,
  fixed,
  locked,
  handoff,
  editLoadout,
  agents,
  head,
  why,
  installed,
  m,
}: {
  anchor: DOMRect
  close: () => void
  call: Call
  host: string
  project?: ProjectId
  value: Slot
  set: (s: Slot) => void
  fixed?: AgentKind
  locked?: string
  handoff?: boolean
  editLoadout?: () => void
  agents?: readonly AgentKind[]
  head?: HeadItem[]
  why: (s: Slot, keep?: AgentKind) => string | null
  installed: AgentKind[]
  m: ModelInfo | undefined
}) {
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(-1)
  useEffect(() => void (q && installed.forEach((a) => loadModels(call, host, a, project))), [!!q])
  const slots = loadout().filter((s) => !agents || agents.includes(s.agent)),
    bare = !!head?.some((h) => h.checked) // a head choice: no model of an agent, so no effort or fast
  const away = (s: Slot) => !!handoff && !!fixed && s.agent !== fixed // a pick opens a new chat on it
  const off = (s: Slot) => why(s, fixed) ?? (fixed && s.agent !== fixed && locked ? locked : null)
  const row = (s: Slot, i?: number): Row => {
    const reason = off(s)
    return {
      id: i === undefined ? `${s.agent}\0${s.model}` : `slot${i}`,
      slot: s,
      agent: s.agent,
      label: nameOf(host, s, project),
      on: !bare && s.agent === value.agent && s.model === (value.model || m?.id),
      aside: reason ?? (away(s) ? t('models.newChatHint') : undefined),
      off: !!reason,
      kbd: i === undefined ? undefined : `${SLOT_KEY}${i + 1}`,
      group: i === undefined ? AGENT_NAME[s.agent] : t('models.workingSet'),
    }
  }
  const f = q.trim().toLowerCase()
  const match = (r: Row) => !f || `${r.label} ${r.slot?.model ?? ''} ${r.agent ?? ''}`.toLowerCase().includes(f)
  const listed = slots.map((s, i) => row(s, i))
  const rows: Row[] = [
    ...(head ?? []).map((h) => ({ id: h.id, label: h.label, act: h.pick, on: h.checked })),
    // the working set in its order, its keys with it (the design's); another agent's model says it opens a new chat
    ...listed,
    // a running chat whose agent has no slot lists that agent's models, so it always has something to switch to; a
    // search lists every installed agent's models
    ...(f || (fixed && !slots.some((s) => s.agent === fixed))
      ? (f ? installed : [fixed!]).flatMap((a) =>
          (peekModels(host, a, project)?.models ?? [])
            .map((x) => row({ agent: a, model: x.id, ...(x.defaultEffort && { effort: x.defaultEffort }) }))
            .filter((r) => !listed.some((l) => same(l.slot!, r.slot!))),
        )
      : []),
  ].filter(match)
  const pick = (r: Row) => !r.off && (close(), r.act ? r.act() : set(r.slot!))
  const efforts = bare ? [] : [...new Set([...(m?.efforts ?? []), ...(value.effort ? [value.effort] : [])])]
  const cur = value.effort || m?.defaultEffort || ''
  return (
    <Popover
      anchor={anchor}
      close={close}
      className="menu model-menu"
      role="dialog"
      aria-label={t('models.model')}
    >
      <div className="menu-search">
        <input
          className="input"
          autoFocus
          value={q}
          placeholder={t('models.searchAll')}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => (setQ(e.target.value), setIdx(-1))}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
              (e.preventDefault(), setIdx(Math.max(0, Math.min(rows.length - 1, idx + (e.key === 'ArrowUp' ? -1 : 1)))))
            else if (e.key === 'Enter' && !imeKey(e.nativeEvent)) {
              const r = rows[idx < 0 ? 0 : idx]
              if (r) (e.preventDefault(), pick(r))
            }
          }}
        />
      </div>
      <div className="model-list">
        {rows.map((r, n) => (
          <Fragment key={r.id}>
            {r.group && r.group !== rows[n - 1]?.group && <div className="rail-lbl">{r.group}</div>}
            <div
              role="menuitemradio"
              aria-checked={r.on}
              className={`mi${r.on ? ' on' : ''}${r.off ? ' off' : ''}${n === idx ? ' is-hover' : ''}`}
              aria-disabled={r.off}
              title={r.aside}
              onMouseMove={() => n !== idx && setIdx(n)}
              onClick={() => pick(r)}
            >
              <span className="mi-label hstack gap-2">
                {r.agent && (
                  <ProvDot
                    agent={r.agent}
                    lg
                  />
                )}
                <span className="trunc">{r.label}</span>
              </span>
              {r.aside && <span className="meta trunc">{r.aside}</span>}
              {r.kbd && <kbd>{r.kbd}</kbd>}
            </div>
          </Fragment>
        ))}
        {!rows.length && <div className="rail-lbl">{slots.length || f ? t('pick.empty') : t('loadout.emptyMenu')}</div>}
      </div>
      {efforts.length > 0 && (
        <>
          <div className="mi-sep" />
          <div className="menu-row">
            <span className="xs muted">{t('models.effortLabel')}</span>
            <Seg
              value={cur}
              label={t('models.effortLabel')}
              options={[...(m?.defaultEffort ? [] : ['']), ...efforts].map((e) => ({ value: e, label: effortWord(e) }))}
              onChange={(e) => set({ ...value, effort: e || undefined })}
            />
          </div>
        </>
      )}
      {!bare && m?.fast && (
        <label className="mi">
          <span className="mi-label">{t('models.fast')}</span>
          <Switch
            checked={!!value.fast}
            onChange={(e) => set({ ...value, fast: e.target.checked || undefined })}
          />
        </label>
      )}
      {editLoadout && (
        <>
          <div className="mi-sep" />
          <div
            role="menuitem"
            tabIndex={0}
            className="mi"
            onClick={() => (close(), editLoadout())}
            onKeyDown={(e) => e.key === 'Enter' && (close(), editLoadout())}
          >
            <span className="muted">{t('models.editSet')}</span>
            <span className="meta">›</span>
          </div>
        </>
      )}
    </Popover>
  )
}

export const SLOT_KEY = MAC ? '^⌘' : 'Ctrl+Alt+'

// A model on the hosts shown: their rows merged by agent and id, the first host's name and effort; its providers'
// models together, so each provider heads one group.
export function mergeModels(on: { host: string; models: ModelInfo[] }[]): { m: ModelInfo; hosts: string[] }[] {
  const by = new Map<string, { m: ModelInfo; hosts: string[] }>()
  for (const { host, models } of on)
    for (const m of models) {
      const x = by.get(m.id)
      if (x) x.hosts.push(host)
      else by.set(m.id, { m, hosts: [host] })
    }
  const groups = new Map<string | undefined, { m: ModelInfo; hosts: string[] }[]>()
  for (const x of by.values()) groups.set(x.m.provider, [...(groups.get(x.m.provider) ?? []), x])
  return [...groups.values()].flat()
}

// Settings › Models: the slots row and one column per agent, every connected host's models or one host's. Native drag
// and drop; every drop has a keyboard and menu equivalent. setup: that agent's settings on that host.
export function Loadout({
  call,
  hosts,
  only,
  setup,
}: {
  call: Call
  hosts: HostState[]
  only: string // the one host shown (the page's host select); '': all
  setup: (a: AgentKind, host: string) => void
}) {
  const slots = loadout()
  const [q, setQ] = useState('')
  // the one drag: what moves (a slot's index or a catalog model) and where it would drop: on slot i (a model replaces
  // it, a slot swaps with it), or into the gap before slot i (a model goes in there while the set has room)
  const [dnd, setDnd] = useState<{ from: number | Slot; over?: { i: number; gap: boolean } } | null>(null)
  const left = useRef(false) // the dragged slot's pointer is out of the slots row
  const [menu, setMenu] = useState<{ at: DOMRect; items: MenuItems } | null>(null)
  const up = hosts.filter((h) => h.connected).map((h) => h.name)
  const down = hosts.filter((h) => !h.connected).map((h) => h.name)
  const one = up.includes(only) ? only : '' // a host that dropped: all again
  const at = one ? [one] : up
  const ups = up.join()
  useEffect(() => {
    for (const h of up) {
      needStatus(call, h)
      for (const a of AGENTS) loadModels(call, h, a)
    }
  }, [ups])
  const src = (s: Slot) => at.find((h) => modelOf(h, s)) ?? up.find((h) => modelOf(h, s)) ?? at[0] ?? ''
  // where a slot runs, of the hosts shown: on none, why; on some, how many, the tip their names. A host whose list is
  // not in, or failed, is neither.
  const runs = (s: Slot) => {
    const why = at.map((h) => unavailable(s, h, peekStatus(h), peekModels(h, s.agent)))
    const on = at.filter((h, n) => !why[n] && modelOf(h, s))
    const no = why.filter((x) => x !== null)
    const off = at.length > 0 && no.length === at.length
    const some = !off && no.length > 0 && on.length > 0
    return {
      off,
      text: off
        ? at.length > 1
          ? t('loadout.nowhere')
          : no[0]!
        : some
          ? t('loadout.someHosts', { n: on.length, all: at.length })
          : null,
      tip: off ? no.join('\n') : some ? on.join(', ') : '',
    }
  }
  const put = (i: number, s: Slot) => {
    const l = slots.filter((x) => !same(x, s))
    const at = Math.min(i, l.length)
    setLoadout(i < l.length ? l.map((x, n) => (n === at ? s : x)) : [...l, s])
  }
  const move = (i: number, to: number) => {
    if (to < 0 || to >= slots.length) return
    const l = [...slots]
    ;[l[i], l[to]] = [l[to]!, l[i]!]
    setLoadout(l)
  }
  const insert = (i: number, s: Slot) => {
    const j = slots.findIndex((x) => same(x, s))
    const l = slots.filter((x) => !same(x, s))
    l.splice(j >= 0 && j < i ? i - 1 : i, 0, s)
    setLoadout(l)
  }
  const remove = (i: number) => setLoadout(slots.filter((_, n) => n !== i))
  const edit = (i: number, p: Partial<Slot>) => setLoadout(slots.map((x, n) => (n === i ? { ...x, ...p } : x)))
  const slotMenu = (i: number): MenuItems => {
    const s = slots[i]!
    const mi = modelOf(src(s), s)
    return [
      ...((mi?.efforts.length ?? 0) > 0 || s.effort
        ? [
            {
              label: t('models.effort'),
              hint: s.effort || t('common.default'),
              sub: effortItems(mi, s.effort ?? '', (e) => edit(i, { effort: e || undefined })),
            },
          ]
        : []),
      ...(mi?.fast
        ? [{ label: t('models.fast'), checked: !!s.fast, act: () => edit(i, { fast: !s.fast || undefined }) }]
        : []),
      { label: t('loadout.moveLeft'), kbd: `${ALT}←`, disabled: i === 0, act: () => move(i, i - 1) },
      { label: t('loadout.moveRight'), kbd: `${ALT}→`, disabled: i === slots.length - 1, act: () => move(i, i + 1) },
      {
        label: t('loadout.makeDefault'),
        disabled: i === 0,
        act: () => setLoadout([s, ...slots.filter((_, n) => n !== i)]),
      },
      null,
      { label: t('common.remove'), kbd: '⌫', danger: true, act: () => remove(i) },
    ]
  }
  const addModel = (s: Slot, at: DOMRect) => {
    if (slots.some((x) => same(x, s))) return
    if (slots.length < MAX_SLOTS) return setLoadout([...slots, s])
    setMenu({
      at,
      items: slots.map((x, i) => ({
        label: t('loadout.replace', { n: i + 1, name: nameOf(src(x), x) }),
        act: () => put(i, s),
      })),
    })
  }
  // the source fades after the browser takes its drag image from it
  const start = (e: React.DragEvent, from: number | Slot) => (
    e.dataTransfer.setData('text/x-dd-slot', ''),
    requestAnimationFrame(() => setDnd({ from }))
  )
  const over = (e: React.DragEvent, i: number) => {
    if (!dnd) return
    e.preventDefault()
    if (dnd.from === i) return dnd.over && setDnd({ from: i })
    const r = e.currentTarget.getBoundingClientRect()
    const y = (e.clientY - r.top) / r.height
    const gap = typeof dnd.from !== 'number' && slots.length < MAX_SLOTS && (y < 0.3 || y > 0.7)
    const o = { i: gap && y > 0.7 ? i + 1 : i, gap }
    if (dnd.over?.i !== o.i || dnd.over.gap !== o.gap) setDnd({ ...dnd, over: o })
  }
  const drop = (e: React.DragEvent) => {
    e.preventDefault()
    const o = dnd?.over
    setDnd(null)
    if (!dnd || !o) return
    if (typeof dnd.from === 'number') move(dnd.from, o.i)
    else (o.gap ? insert : put)(o.i, dnd.from)
  }
  const here = dnd?.over
  const model = dnd && typeof dnd.from !== 'number' ? dnd.from : null
  const ql = q.trim().toLowerCase()
  return (
    <>
      <span className="xs muted">{t('loadout.note')}</span>
      <div className="builder">
        <div
          className="vstack"
          role="list"
          aria-label={t('loadout.title')}
          onDragOver={(e) => ((left.current = false), here && e.preventDefault())}
          onDrop={drop}
          onDragLeave={(e) => {
            left.current = outside(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)
            if (left.current && dnd?.over) setDnd({ from: dnd.from })
          }}
        >
          {slots.map((s, i) => {
            const run = runs(s)
            const reason = run.text
            const on = here && !here.gap && here.i === i
            const mark = on ? ' is-over' : here?.gap && here.i === i ? ' drop-t' : ''
            return (
              <div
                key={i}
                role="listitem"
                tabIndex={0}
                className={`slot-row${i === 0 ? ' def' : ''}${run.off ? ' off' : ''}${dnd?.from === i ? ' is-source' : ''}${mark}`}
                draggable
                title={run.tip || undefined}
                aria-label={`${i + 1}: ${slotLabel(src(s), s)}${reason ? ` (${[reason, run.tip].filter(Boolean).join(': ')})` : ''}`}
                onDragOver={(e) => over(e, i)}
                onDragStart={(e) => (start(e, i), (e.dataTransfer.effectAllowed = 'move'), (left.current = false))}
                onDragEnd={(e) => (setDnd(null), e.dataTransfer.dropEffect === 'none' && left.current && remove(i))}
                onClick={(e) => setMenu({ at: e.currentTarget.getBoundingClientRect(), items: slotMenu(i) })}
                onKeyDown={(e) => {
                  const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]
                  if (e.altKey && dir) {
                    e.preventDefault()
                    const to = i + dir
                    const list = e.currentTarget.parentElement
                    move(i, to)
                    requestAnimationFrame(() => (list?.children[to] as HTMLElement | undefined)?.focus()) // focus follows the slot
                  } else if (e.key === 'Backspace' || e.key === 'Delete') (e.preventDefault(), remove(i))
                  else if (e.key === 'Enter' || e.key === ' ')
                    (e.preventDefault(), setMenu({ at: e.currentTarget.getBoundingClientRect(), items: slotMenu(i) }))
                }}
              >
                <div className="hstack gap-2 grow">
                  <span className="drag-handle">
                    <Icon
                      name="grip"
                      size={14}
                    />
                  </span>
                  <span className="slot-num">{i + 1}</span>
                  <ProvDot
                    agent={s.agent}
                    lg
                  />
                  <div className="grow">
                    {on && model ? (
                      <>
                        <div className="trunc muted">
                          <del>{nameOf(src(s), s)}</del>
                        </div>
                        <div className="xs trunc">{nameOf(src(model), model)}</div>
                      </>
                    ) : (
                      <>
                        <div className={i === 0 ? 'trunc strong' : 'trunc'}>{nameOf(src(s), s)}</div>
                        {reason && <div className={`xs trunc ${run.off ? 'warn' : 'muted'}`}>{reason}</div>}
                      </>
                    )}
                  </div>
                </div>
                <span className="meta">{[s.effort, s.fast && t('models.fast')].filter(Boolean).join(' · ')}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('common.remove')}
                  onClick={(e) => (e.stopPropagation(), remove(i))}
                >
                  <Icon
                    name="x"
                    size={14}
                  />
                </button>
              </div>
            )
          })}
          {slots.length < MAX_SLOTS && (
            <div
              className={`drop-zone${here?.i === slots.length && model ? ' is-over' : ''}`}
              onDragOver={(e) => {
                if (!model) return
                e.preventDefault()
                if (here?.i !== slots.length) setDnd({ from: model, over: { i: slots.length, gap: true } })
              }}
            >
              {model ? t('loadout.drop') : t('loadout.empty')}
            </div>
          )}
          <span className="xs muted">{t('loadout.keys', { slot: SLOT_KEY })}</span>
        </div>
        <div className="vstack">
          <input
            type="search"
            className="input"
            placeholder={t('models.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            spellCheck={false}
          />
          {!one && down.length > 0 && <span className="xs muted">{t('loadout.down', { hosts: down.join(', ') })}</span>}
          <div className="scroll-box catalog">
            {AGENTS.map((a) => {
              const lists = at.map((host) => ({ host, gap: agentGap(a, peekStatus(host)), l: peekModels(host, a) }))
              const ready = lists.filter((x) => !x.gap)
              const listed = ready.filter((x) => x.l?.models.length)
              const all = mergeModels(listed.map(({ host, l }) => ({ host, models: l!.models })))
              const ms = all.filter(({ m }) => !ql || `${m.name} ${m.id}`.toLowerCase().includes(ql))
              return (
                <div key={a}>
                  <div className="rail-lbl">{AGENT_NAME[a]}</div>
                  {ms.map(({ m, hosts: on }, n) => {
                    const s: Slot = { agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }
                    const inSlot = slots.some((x) => same(x, s))
                    return (
                      <Fragment key={m.id}>
                        {m.provider && m.provider !== ms[n - 1]?.m.provider && (
                          <div className="meta px-3">{m.provider}</div>
                        )}
                        <div
                          className={`line-row inset${inSlot ? ' on' : ''}${model && same(model, s) ? ' is-source' : ''}`}
                          draggable
                          title={one ? m.id : `${m.id}\n${on.join(', ')}`}
                          onDragStart={(e) => (start(e, s), (e.dataTransfer.effectAllowed = 'copy'))}
                          onDragEnd={() => setDnd(null)}
                        >
                          <span className="hstack gap-2">
                            <span className="drag-handle">
                              <Icon
                                name="grip"
                                size={14}
                              />
                            </span>
                            <ProvDot
                              agent={a}
                              lg
                            />
                            <span className="trunc">{m.name}</span>
                            {!one && up.length > 1 && (
                              <span className="meta trunc">
                                {on.length === hosts.length ? t('accounts.scope') : on.join(', ')}
                              </span>
                            )}
                          </span>
                          {inSlot ? (
                            <Icon
                              name="check"
                              size={14}
                            />
                          ) : (
                            <button
                              type="button"
                              className="btn sm"
                              aria-label={`${t('loadout.add')}: ${m.name}`}
                              onClick={(e) => addModel(s, e.currentTarget.getBoundingClientRect())}
                            >
                              + {t('loadout.addShort')}
                            </button>
                          )}
                        </div>
                      </Fragment>
                    )
                  })}
                  {ready.some((x) => !x.l) && <div className="xs muted px-3">{t('common.loading')}</div>}
                  {all.length > 0 && !ms.length && <div className="xs muted px-3">{t('pick.empty')}</div>}
                  {lists.map(({ host, gap, l }) =>
                    gap ? (
                      <div
                        key={host}
                        className="xs muted px-3"
                      >
                        {t(`loadout.gap.${gap}`, { host })}{' '}
                        <button
                          className="link"
                          aria-label={t('loadout.setupOn', { agent: AGENT_NAME[a], host })}
                          onClick={() => setup(a, host)}
                        >
                          {t('loadout.setup')}
                        </button>
                      </div>
                    ) : (
                      l?.error
                      && !l.models.length && (
                        <div
                          key={host}
                          className="xs muted px-3"
                        >
                          {t('loadout.gap.failed', { host, err: l.error })}{' '}
                          <button
                            className="link"
                            aria-label={t('loadout.retryOn', { agent: AGENT_NAME[a], host })}
                            disabled={l.asking}
                            onClick={() => loadModels(call, host, a, undefined, Infinity)}
                          >
                            {t(l.asking ? 'common.loading' : 'tab.retry')}
                          </button>
                        </div>
                      )
                    ),
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {menu && (
        <Menu
          anchor={menu.at}
          items={menu.items}
          close={() => setMenu(null)}
        />
      )}
    </>
  )
}

// A gate's model (gateHead): Off and TypeSafe above claude's models. The factory's gates and the approvals' reviewer.
// A function, not a component: its ModelMenu stays in the caller's tree.
export function gateMenu({
  call,
  host,
  project,
  cur,
  set,
  note,
  typesafe,
}: {
  call: Call
  host: string
  project?: ProjectId
  cur: GateConfig | false | undefined
  set: (c: GateConfig | null) => void
  note: string
  typesafe: string | undefined
}) {
  const c = gateClaude(cur)
  return (
    <ModelMenu
      call={call}
      host={host}
      project={project}
      value={c ? slotOf(c) : { agent: 'claude', model: '' }}
      set={(x) => set(configOf(x) as GateConfig)}
      agents={['claude']}
      head={gateHead(cur, typesafe, set)}
      label={c ? undefined : configLabel(cur, typesafe)}
      note={note}
    />
  )
}
