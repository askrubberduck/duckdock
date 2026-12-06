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
  windowLabel,
  type Slot,
} from '../client/models.ts'
import type { BrowserProfile, Lab, Links, OpenLinks, PrefLang } from '../client/prefs.ts'
import { loadModels, loadUsage, needStatus, peekModels, peekStatus, useDomainValue, useUp } from '../client/scope.ts'
import { changed, notify, msg, notifyError } from '../client/store.ts'
import type { Client, HostState, SelfUpdate } from '../client/types.ts'
import { locale, optionName, t } from '../i18n/index.ts'
import {
  AGENTS,
  type AgentKind,
  type AgentOption,
  type GateConfig,
  type ModelInfo,
  type Result,
  type ProjectId,
} from '../protocol.ts'
import { ALT, kbd, MAC } from './keys.ts'
import { usePhone } from './phone.tsx'
import { applyLang } from './prefs.ts'
import { isRemote } from './tauri.ts'
import { AgentGlyph, Icon } from './ui/icons.tsx'
import { Menu, PickList, Popover, Seg, type MenuItems, type PickItem } from './ui/menu.tsx'
import { Dialog, Switch } from './ui/ui.tsx'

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

// One line for the model menu: "5-hour 42% · Week 61%".
const usageLine = (u: Result<'agent.usage'>) =>
  u.windows
    .slice(0, 2)
    .map((w) => `${windowLabel(w.label)} ${w.usedPercent ?? '?'}%`)
    .join(' · ')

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
// An agent option's submenu: its default, then its values (description as the tooltip).
export function optionItems(o: AgentOption, v: string, set: (v: string | null) => void): MenuItems {
  return [
    {
      label: o.default ? t('models.defaultIs', { name: o.default }) : t('common.default'),
      checked: !v,
      act: () => set(null),
    },
    ...o.values.map((x) => ({ label: x.name, title: x.description, checked: x.id === v, act: () => set(x.id) })),
  ]
}

// The full picker: every listed model of every agent on the host, grouped by agent then provider. Picking
// uses a model once; "+" adds it to the loadout. A typed id that is not listed can be used as is (agent:
// the current selection's).
function ModelPicker({
  host,
  project,
  agents,
  agent,
  value,
  pick,
  close,
}: {
  host: string
  project?: ProjectId
  agents: AgentKind[]
  agent: AgentKind
  value?: Slot
  pick: (s: Slot) => void
  close: () => void
}) {
  const [q, setQ] = useState('')
  const slots = loadout()
  const add = (s: Slot) => {
    if (slots.some((x) => same(x, s)) || slots.length >= MAX_SLOTS) return
    setLoadout([...slots, s])
  }
  const items: (PickItem & { slot: Slot })[] = agents.flatMap((a) => {
    const l = peekModels(host, a, project)
    return (l?.models ?? []).map((m) => {
      const slot = { agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }
      const inLoadout = slots.some((x) => same(x, slot))
      return {
        id: `${a}\0${m.id}`,
        label: m.name,
        group: m.provider ? `${AGENT_NAME[a]} · ${m.provider}` : AGENT_NAME[a],
        keywords: `${m.id} ${a} ${AGENT_NAME[a]}`,
        slot,
        hint: m.name !== m.id ? m.id : undefined,
        glyph: <AgentGlyph agent={a} />,
        badge: inLoadout ? t('loadout.inLoadout') : undefined,
        extra: (
          <>
            {value && same(value, slot) && (
              <Icon
                name="check"
                size={12}
              />
            )}
            {!inLoadout && slots.length < MAX_SLOTS && (
              <button
                type="button"
                className="ghost add-slot"
                title={t('loadout.add')}
                aria-label={t('loadout.add')}
                onClick={(e) => (e.stopPropagation(), add(slot))}
              >
                <Icon
                  name="plus"
                  size={12}
                />
              </button>
            )}
          </>
        ),
      }
    })
  })
  const typed = q.trim()
  if (typed && !items.some((x) => x.slot.model === typed))
    items.push({
      id: `custom\0${typed}`,
      label: t('models.use', { id: typed }),
      group: t('models.custom'),
      slot: { agent, model: typed },
    })
  const loading = agents.some((a) => peekModels(host, a, project) === null)
  const errors = agents
    .map((a) => peekModels(host, a, project)?.error)
    .filter(Boolean)
    .join('\n')
  return (
    <Dialog
      className="picker"
      onClose={close}
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), close())}
    >
      <PickList
        items={items}
        q={q}
        setQ={setQ}
        placeholder={t('models.search')}
        cur={value && items.find((x) => same(value, x.slot))?.id}
        onPick={(x) => (close(), pick(x.slot))}
        empty={loading ? t('common.loading') : errors || undefined}
      />
    </Dialog>
  )
}

// The one model menu: the loadout (greyed where this host can't run a slot), search over every listed model,
// effort and fast for the current model, and the current agent's usage line. fixed: a running chat's agent; other
// agents' rows show disabled, with locked as the reason, or with handoff under "Other agents", picked as any (set opens
// a new chat on them). options/setOption: a chat's agent options (absent: none shown).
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
  openAgent,
  note,
  agents,
  head,
  label: own,
  options,
  setOption,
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
  openAgent?: (a: AgentKind) => void
  note?: string
  agents?: readonly AgentKind[]
  head?: HeadItem[]
  label?: string
  options?: Record<string, string>
  setOption?: (id: string, v: string | null) => void
}) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const [all, setAll] = useState(false)
  const why = useAvailability(call, host, true, project)
  useEffect(() => loadModels(call, host, value.agent, project), [host, project, value.agent]) // the name, or what "default" resolves to
  const m =
    modelOf(host, value, project)
    ?? (value.model ? undefined : peekModels(host, value.agent, project)?.models.find((x) => x.isDefault))
  const label =
    own
    ?? [
      value.model ? nameOf(host, value, project) : m ? t('models.defaultIs', { name: m.name }) : t('common.default'),
      value.effort,
      value.fast && t('models.fast'),
    ]
      .filter(Boolean)
      .join(' · ')
  const st = peekStatus(host)
  const installed = AGENTS.filter(
    (a) => (!st || (st.tools[a] && (!st.agents[a].off || a === fixed))) && (!agents || agents.includes(a)),
  )
  return (
    <>
      <button
        type="button"
        className="chip model-chip"
        title={note ?? t('models.model')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        {own === undefined && <AgentGlyph agent={value.agent} />}
        <span className="chip-val">{label}</span>
        <Icon
          name="chevronDown"
          size={12}
        />
      </button>
      {at && (
        <MenuPanel
          anchor={at}
          close={() => setAt(null)}
          {...{
            call,
            host,
            project,
            value,
            set,
            fixed,
            locked,
            handoff,
            editLoadout,
            openAgent,
            agents,
            head,
            why,
            installed,
            m,
            options,
            setOption,
          }}
          more={() => (setAt(null), setAll(true))}
        />
      )}
      {all && (
        <ModelPicker
          host={host}
          project={project}
          agents={installed}
          agent={value.agent}
          value={value}
          pick={set}
          close={() => setAll(false)}
        />
      )}
    </>
  )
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
  openAgent,
  agents,
  head,
  why,
  installed,
  m,
  more,
  options,
  setOption,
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
  openAgent?: (a: AgentKind) => void
  agents?: readonly AgentKind[]
  head?: HeadItem[]
  why: (s: Slot, keep?: AgentKind) => string | null
  installed: AgentKind[]
  m: ModelInfo | undefined
  more: () => void
  options?: Record<string, string>
  setOption?: (id: string, v: string | null) => void
}) {
  const [q, setQ] = useState('')
  const [sub, setSub] = useState<{ at: DOMRect; items: () => MenuItems } | null>(null) // the open submenu: effort, or an option's
  const open = (items: () => MenuItems) => (e: { currentTarget: HTMLElement }) =>
    setSub({ at: e.currentTarget.getBoundingClientRect(), items })
  const agentOpts = setOption ? (peekModels(host, value.agent, project)?.options ?? []) : []
  // hostd answers from its 60 s cache; nothing polls (the hosts domain keeps it)
  const up = useUp(host)
  useEffect(() => void loadUsage(call, host, value.agent), [host, value.agent, up])
  const u = useDomainValue('hosts', (s) => s.by[host]?.usage[value.agent] ?? null)
  const usage = u ? usageLine(u) : ''
  useEffect(() => void (q && installed.forEach((a) => loadModels(call, host, a, project))), [!!q])
  const pick = (s: Slot) => (close(), set(s))
  const slots = loadout().filter((s) => !agents || agents.includes(s.agent)),
    bare = !!head?.some((h) => h.checked) // a head choice: no model of an agent, so no effort or fast
  const away = (s: Slot) => !!handoff && !!fixed && s.agent !== fixed // a pick opens a new chat on it
  const off = (s: Slot) => why(s, fixed) ?? (fixed && s.agent !== fixed && locked ? locked : null)
  const row = (s: Slot, i?: number): PickItem & { slot: Slot } => {
    const reason = off(s)
    return {
      id: i === undefined ? `${s.agent}\0${s.model}` : `slot${i}`,
      slot: s,
      label: nameOf(host, s, project),
      keywords: `${s.model} ${s.agent} ${AGENT_NAME[s.agent]}`,
      glyph: <AgentGlyph agent={s.agent} />,
      hint: [s.effort, s.fast && t('models.fast')].filter(Boolean).join(' ') || undefined,
      extra: !bare && same(s, value) && (
        <Icon
          name="check"
          size={12}
        />
      ),
      badge: reason ?? undefined,
      disabled: !!reason,
      cls: reason ? 'off' : '',
      kbd: i === undefined ? undefined : `${SLOT_KEY}${i + 1}`,
      group:
        i === undefined
          ? modelOf(host, s, project)?.provider
            ? `${AGENT_NAME[s.agent]} · ${modelOf(host, s, project)!.provider}`
            : AGENT_NAME[s.agent]
          : undefined,
      ...(away(s) && {
        hint: t('models.newChatHint'),
        group: t('models.otherAgents'),
        groupNote: t('models.otherAgentsNote'),
      }),
    }
  }
  const items: (PickItem & { slot?: Slot; act?: () => void })[] = [
    ...(head ?? []).map((h) => ({
      id: h.id,
      label: h.label,
      act: h.pick,
      extra: h.checked && (
        <Icon
          name="check"
          size={12}
        />
      ),
    })),
    ...slots.flatMap((s, i) => (away(s) ? [] : [row(s, i)])),
    // a running chat whose agent has no slot lists that agent's models, so it always has something to switch to
    ...(q || (fixed && !slots.some((s) => s.agent === fixed))
      ? (q ? installed : [fixed!]).flatMap((a) =>
          (peekModels(host, a, project)?.models ?? []).map((x) =>
            row({ agent: a, model: x.id, ...(x.defaultEffort && { effort: x.defaultEffort }) }),
          ),
        )
      : []),
    ...slots.flatMap((s, i) => (away(s) ? [row(s, i)] : [])),
  ]
  const efforts = bare ? [] : (m?.efforts ?? [])
  const effortSub = () => effortItems(m, value.effort ?? '', (e) => set({ ...value, effort: e || undefined }))
  return (
    <Popover
      anchor={anchor}
      close={close}
      className="menu model-menu"
      role="dialog"
      aria-label={t('models.model')}
    >
      <PickList
        items={items}
        q={q}
        setQ={setQ}
        placeholder={t('models.searchAll')}
        cur={bare ? head?.find((h) => h.checked)?.id : items.find((x) => x.slot && same(x.slot, value))?.id}
        onPick={(x) => !x.disabled && (x.act ? (close(), x.act()) : pick(x.slot!))}
        empty={slots.length ? t('pick.empty') : t('loadout.emptyMenu')}
      />
      {editLoadout && (
        <>
          <button
            type="button"
            className="mi ghost"
            onClick={more}
          >
            <Icon
              name="plus"
              size={12}
            />
            <span className="mi-label">{t('loadout.addModels')}</span>
          </button>
          <div className="mi-sep" />
        </>
      )}
      {(efforts.length > 0 || (!bare && value.effort)) && (
        <button
          type="button"
          className="mi ghost"
          aria-haspopup="menu"
          onClick={open(effortSub)}
          onKeyDown={(e) => e.key === 'ArrowRight' && open(effortSub)(e)}
        >
          <span className="mi-label">{t('models.effort')}</span>
          <span className="dim">{value.effort || t('common.default')}</span>
          <Icon name="chevronRight" />
        </button>
      )}
      {agentOpts.map((o) => {
        const v = options?.[o.id] ?? ''
        const items = () => optionItems(o, v, (x) => setOption!(o.id, x))
        return (
          <button
            key={o.id}
            type="button"
            className="mi ghost"
            aria-haspopup="menu"
            onClick={open(items)}
            onKeyDown={(e) => e.key === 'ArrowRight' && open(items)(e)}
          >
            <span className="mi-label">{optionName(o)}</span>
            <span className="dim">{o.values.find((x) => x.id === v)?.name ?? (v || t('common.default'))}</span>
            <Icon name="chevronRight" />
          </button>
        )
      })}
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
          <div className="model-menu-foot">
            <button
              type="button"
              className="link"
              onClick={() => (close(), editLoadout())}
            >
              <Icon
                name="settings"
                size={12}
              />{' '}
              {t('loadout.edit')}
            </button>
            <span className="grow" />
            <kbd>{kbd('?')}</kbd>
            <span className="dim small">{t('models.cycleEffort')}</span>
          </div>
        </>
      )}
      {usage && openAgent && (
        <button
          type="button"
          className="ghost usage-line small"
          onClick={() => (close(), openAgent(value.agent))}
        >
          {AGENT_NAME[value.agent]} · {usage}
        </button>
      )}
      {sub && (
        <Menu
          anchor={sub.at}
          items={sub.items()}
          close={() => setSub(null)}
          back={() => setSub(null)}
        />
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

const SEG_HOSTS = 4 // more hosts than this: a select
// Settings › Models: the slots row and one column per agent, every connected host's models or one host's. Native drag
// and drop; every drop has a keyboard and menu equivalent. setup: that agent's settings on that host.
export function Loadout({
  call,
  hosts,
  setup,
}: {
  call: Call
  hosts: HostState[]
  setup: (a: AgentKind, host: string) => void
}) {
  const slots = loadout()
  const [q, setQ] = useState('')
  const [only, setOnly] = useState('') // the one host shown; '': all
  const [drag, setDrag] = useState(false)
  const left = useRef(false) // the dragged slot's pointer is out of the slots row
  const [menu, setMenu] = useState<{ at: DOMRect; items: MenuItems } | null>(null)
  const phone = usePhone()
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
  const data = (e: React.DragEvent) => {
    const slot = e.dataTransfer.getData('text/x-dd-slot')
    const model = e.dataTransfer.getData('text/x-dd-model')
    return { slot: slot === '' ? null : Number(slot), model: model ? (JSON.parse(model) as Slot) : null }
  }
  const ql = q.trim().toLowerCase()
  const hostOpts = [{ value: '', label: t('settings.allHosts') }, ...up.map((h) => ({ value: h, label: h }))]
  return (
    <>
      <section className="card">
        <header>
          <b>{t('loadout.title')}</b>
          <span className="dim">{t('loadout.note')}</span>
        </header>
        <div
          className="slots"
          role="list"
          aria-label={t('loadout.title')}
          onDragOver={() => (left.current = false)}
          onDragLeave={(e) => (left.current = outside(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY))}
        >
          {Array.from({ length: MAX_SLOTS }, (_, i) => {
            const s = slots[i]
            const run = s && runs(s)
            const reason = run?.text
            const drop = {
              onDragOver: (e: React.DragEvent) => e.preventDefault(),
              onDrop: (e: React.DragEvent) => {
                e.preventDefault()
                setDrag(false)
                const d = data(e)
                if (d.model) put(i, d.model)
                else if (d.slot !== null && s) move(d.slot, i)
              },
            }
            if (!s)
              return (
                <div
                  key={i}
                  role="listitem"
                  className={`slot empty${drag ? ' target' : ''}`}
                  {...drop}
                >
                  <span className="slot-empty">{drag ? t('loadout.drop') : t('loadout.empty')}</span>
                  <span className="slot-n">{i + 1}</span>
                </div>
              )
            return (
              <div
                key={i}
                role="listitem"
                tabIndex={0}
                className={`slot${run?.off ? ' off' : ''}`}
                draggable
                title={run?.tip || undefined}
                aria-label={`${i + 1}: ${slotLabel(src(s), s)}${reason ? ` (${[reason, run?.tip].filter(Boolean).join(': ')})` : ''}`}
                {...drop}
                onDragStart={(e) => (
                  e.dataTransfer.setData('text/x-dd-slot', String(i)),
                  (e.dataTransfer.effectAllowed = 'move'),
                  (left.current = false),
                  setDrag(true)
                )}
                onDragEnd={(e) => (setDrag(false), e.dataTransfer.dropEffect === 'none' && left.current && remove(i))}
                onClick={(e) => setMenu({ at: e.currentTarget.getBoundingClientRect(), items: slotMenu(i) })}
                onKeyDown={(e) => {
                  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                    e.preventDefault()
                    const to = i + (e.key === 'ArrowLeft' ? -1 : 1)
                    const row = e.currentTarget.parentElement
                    move(i, to)
                    requestAnimationFrame(() => (row?.children[to] as HTMLElement | undefined)?.focus()) // focus follows the slot
                  } else if (e.key === 'Backspace' || e.key === 'Delete') (e.preventDefault(), remove(i))
                  else if (e.key === 'Enter' || e.key === ' ')
                    (e.preventDefault(), setMenu({ at: e.currentTarget.getBoundingClientRect(), items: slotMenu(i) }))
                }}
              >
                {i === 0 && <span className="badge">{t('loadout.default')}</span>}
                <AgentGlyph
                  agent={s.agent}
                  size={20}
                />
                <span className="slot-name trunc">{nameOf(src(s), s)}</span>
                <span className="slot-effort mono">
                  {[s.effort, s.fast && t('models.fast')].filter(Boolean).join(' · ') || ' '}
                </span>
                {reason && <span className={`small ${run?.off ? 'slot-why' : 'dim'}`}>{reason}</span>}
                <span className="slot-n">{i + 1}</span>
              </div>
            )
          })}
        </div>
        <small className="dim">{t('loadout.keys', { slot: SLOT_KEY })}</small>
      </section>
      <section className="card">
        <header className="models-head">
          <b>{t('loadout.models')}</b>
          {up.length > 1
            && (phone || up.length > SEG_HOSTS ? (
              <select
                aria-label={t('agents.col.host')}
                value={one}
                onChange={(e) => setOnly(e.target.value)}
              >
                {hostOpts.map((o) => (
                  <option
                    key={o.value}
                    value={o.value}
                  >
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <Seg
                name="models-host"
                label={t('agents.col.host')}
                value={one}
                onChange={setOnly}
                options={hostOpts}
              />
            ))}
          <span className="grow" />
          <input
            type="search"
            className="loadout-search"
            placeholder={t('models.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            spellCheck={false}
          />
        </header>
        {!one && down.length > 0 && <small className="dim">{t('loadout.down', { hosts: down.join(', ') })}</small>}
        <div className="model-cols">
          {AGENTS.map((a) => {
            const lists = at.map((host) => ({ host, gap: agentGap(a, peekStatus(host)), l: peekModels(host, a) }))
            const ready = lists.filter((x) => !x.gap)
            const listed = ready.filter((x) => x.l?.models.length)
            const all = mergeModels(listed.map(({ host, l }) => ({ host, models: l!.models })))
            const ms = all.filter(({ m }) => !ql || `${m.name} ${m.id}`.toLowerCase().includes(ql))
            return (
              <div
                key={a}
                className="model-col"
              >
                <div className="model-col-head">
                  <AgentGlyph agent={a} />
                  {AGENT_NAME[a]}
                </div>
                {ms.map(({ m, hosts: on }, n) => {
                  const s: Slot = { agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }
                  const inSlot = slots.some((x) => same(x, s))
                  return (
                    <Fragment key={m.id}>
                      {m.provider && m.provider !== ms[n - 1]?.m.provider && (
                        <div className="model-col-group">{m.provider}</div>
                      )}
                      <button
                        className={`model-row${inSlot ? ' on' : ''}`}
                        draggable
                        title={one ? m.id : `${m.id}\n${on.join(', ')}`}
                        onDragStart={(e) => (
                          e.dataTransfer.setData('text/x-dd-model', JSON.stringify(s)),
                          (e.dataTransfer.effectAllowed = 'copy'),
                          setDrag(true)
                        )}
                        onDragEnd={() => setDrag(false)}
                        onClick={(e) => addModel(s, e.currentTarget.getBoundingClientRect())}
                      >
                        <span className="grow model-at">
                          <span className="trunc">{m.name}</span>
                          {!one && up.length > 1 && (
                            <small className="dim trunc">
                              {on.length === hosts.length ? t('accounts.scope') : on.join(', ')}
                            </small>
                          )}
                        </span>
                        {inSlot && (
                          <Icon
                            name="check"
                            size={12}
                          />
                        )}
                        <Icon
                          name="grip"
                          size={12}
                        />
                      </button>
                    </Fragment>
                  )
                })}
                {ready.some((x) => !x.l) && <div className="dim small">{t('common.loading')}</div>}
                {all.length > 0 && !ms.length && <div className="dim small">{t('pick.empty')}</div>}
                {lists.map(({ host, gap, l }) =>
                  gap ? (
                    <div
                      key={host}
                      className="model-gap dim small"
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
                        className="model-gap dim small"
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
      </section>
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
