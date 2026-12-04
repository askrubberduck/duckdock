/** @jsxImportSource react */
// The one kit editor: Settings › Kits' Edit and New kit (kit-new.tsx KitEdit) and Prepare server's Kit step
// (prep-parts.tsx). Under the caller's name rows: the description and agents, then Tools, Skills and plugins, and
// Contents. The draft, its rules and its save are src/client/kit-edit.ts; this renders them. KitSide is its preview.
import { type ReactNode, useEffect, useId, useState } from 'react'

import { AGENT_TRAITS, DUCK_MARKET, KIT_AGENTS } from '../agents.ts'
import {
  addTake,
  agentPicks,
  type CmdField,
  cmdChanged,
  cmdOf,
  dec,
  draftParts,
  type DraftPart,
  type KitDraft,
  marketSkillOn,
  NO_PICKS,
  ownInstall,
  pluginLines,
  plugAgent,
  pluginOn,
  removeMcp,
  removePart,
  resetCmd,
  setCmd,
  textPath,
  toggleAgent,
  toggleHostSkill,
  toggleMarketSkill,
  togglePlugin,
} from '../client/kit-edit.ts'
import { AGENT_NAME } from '../client/look.ts'
import {
  dropped,
  inScript,
  type KitPlugin,
  REC,
  SETUP_GROUPS,
  SETUP_ITEMS,
  type SetupId,
  type SetupSelection,
  setupKit,
  setupLine,
  setupLines,
} from '../client/setup-kit.ts'
import { msg } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { duckFirst, duckSkillsFirst, marketOfSource, recPlugin, recSkill } from '../marketplaces.ts'
import type { AgentKind, KitShow, LibraryKit, Marketplace, MarketPlugin } from '../protocol.ts'
import { FromHost, FromKit, TextDialog, useCapturable, WritePart } from './kit-edit.tsx'
import type { WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'

type Call = Pick<WsClient, 'call'>
const GROUPS = Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][]
// the items with a row of their own: a dep among them shows there, not as a + badge
const ROWS = new Set<string>(GROUPS.flatMap(([, ids]) => ids))
const tog = <T,>(s: Set<T>, v: T) => {
  const n = new Set(s)
  if (n.has(v)) n.delete(v)
  else n.add(v)
  return n
}
const howBadge = (how: string) => <span className="badge how">{how}</span>
const recBadge = () => <span className="badge">{t('ke.rec')}</span>

// A group of rows under a header that folds it.
export function Group({
  name,
  count,
  shown,
  toggle,
  locked,
  children,
}: {
  name: ReactNode
  count: ReactNode
  shown: boolean
  toggle: () => void
  locked?: boolean // a search opens every group
  children: ReactNode
}) {
  const body = useId()
  return (
    <div className="grp">
      <button
        type="button"
        className="grp-h"
        aria-expanded={shown}
        aria-controls={shown ? body : undefined}
        disabled={locked}
        onClick={toggle}
      >
        <span className="chev">›</span>
        {name}
        <span className="cnt">{count}</span>
      </button>
      {shown && (
        <div
          className="alias-list"
          id={body}
        >
          {children}
        </div>
      )}
    </div>
  )
}

// A host's marketplaces for an agent (kit.marketplaces), each read when it opens (kit.marketplace), and those added by
// their source. on: the section shows.
function useMarkets(client: Call, host: string, agent: AgentKind, on: boolean) {
  const key = `${host}\0${agent}`
  const [by, setBy] = useState<Record<string, Marketplace[] | string>>({})
  const [added, setAdded] = useState(() => new Set<string>())
  useEffect(() => {
    if (!on || !host || by[key]) return
    client.call(host, 'kit.marketplaces', { agent }).then(
      (r) => setBy((b) => ({ ...b, [key]: r.marketplaces })),
      (e: unknown) => setBy((b) => ({ ...b, [key]: msg(e) })),
    )
  }, [key, on])
  const put = (m: Marketplace) =>
    setBy((b) => {
      const l = Array.isArray(b[key]) ? b[key] : []
      return { ...b, [key]: l.some((x) => x.name === m.name) ? l.map((x) => (x.name === m.name ? m : x)) : [...l, m] }
    })
  const read = (m: Marketplace) =>
    void client
      .call(host, 'kit.marketplace', { agent, name: m.name, ...(m.source && { source: m.source }) })
      .then(put, (e: unknown) => put({ ...m, plugins: [], error: msg(e) }))
  // by the name its marketplace.json gives: the one its CLI registers
  const add = (source: string) =>
    client
      .call(host, 'kit.marketplace', { agent, source })
      .then((m) => (put(m), setAdded((s) => new Set([...s, `${key}\0${m.name}`])), m))
  const l = by[key]
  return {
    list: Array.isArray(l) ? duckFirst(l) : null,
    err: typeof l === 'string' ? l : '',
    read,
    add,
    added: (n: string) => added.has(`${key}\0${n}`),
  }
}

// The preview of a selection's kit.toml and install.sh (serve's kit.setup).
export function usePreview(client: Pick<WsClient, 'setupKit'>, sel: SetupSelection, name: string, on = true) {
  const [preview, setPreview] = useState<{ toml: string; install: string | null } | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    client.setupKit(sel, name).then(
      (f) => live && setPreview(f),
      () => {},
    )
    return () => void (live = false)
  }, [JSON.stringify(sel), name, on])
  return preview
}

// The editor's side: kit.toml and install.sh as they will be, the plugins' CLI lines, then the caller's notes.
export function KitSide({
  preview,
  plugins,
  children,
}: {
  preview: { toml: string; install: string | null } | null
  plugins: readonly KitPlugin[]
  children?: ReactNode
}) {
  const cli = pluginLines(plugins)
  return (
    <div className="toml">
      <span className="lbl">kit.toml</span>
      <pre className="log">{preview?.toml ?? ''}</pre>
      <span className="lbl">install.sh</span>
      <pre className="log">{preview ? (preview.install ?? t('prep.kit.noScripts')) : ''}</pre>
      {!!cli.length && (
        <>
          <span className="lbl">{t('ke.side.plugins')}</span>
          <pre className="log">{cli.join('\n')}</pre>
        </>
      )}
      {children}
    </div>
  )
}

type Sec = 'tools' | 'plug' | 'parts'
type Add = null | 'host' | 'kit' | 'write'
const EMPTY: KitShow = { version: '', files: [], mcp: [], tools: [], manifest: {} }

type KitEditorProps = {
  client: Call
  src: string // the kits' source: another kit's parts and this one's texts
  d: KitDraft
  set: (f: (d: KitDraft) => KitDraft) => void
  head: ReactNode // the caller's name rows
  name: string // the kit's name, for its tools
  kit?: LibraryKit // the library kit edited (its texts); none: a new or a setup kit
  show?: KitShow
  others: LibraryKit[] // the library's other kits, for From another kit
  hosts?: string[] // the hosts to read marketplaces on; none: d.read alone (Prepare server's host)
  sudo?: boolean // Prepare server: the user or sudo part needs sudo
  // Prepare server: Required shows, git is required; from: the tools My kits bring; mine: its group; bar: its import
  prep?: { from: Map<SetupId, string[]> }
  mine?: ReactNode
  bar?: ReactNode
}

export function KitEditor(p: KitEditorProps) {
  const { d, set } = p
  const [sec, setSec] = useState<Sec>('tools')
  const [ag, setAg] = useState<AgentKind>(d.agents[0] ?? 'claude')
  const a = d.agents.includes(ag) ? ag : (d.agents[0] ?? ag)
  const [open, setOpen] = useState(() => new Set<string>(['req', 'agents', 'dd', 'rec', 'mine']))
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState<Add>(null)
  const [text, setText] = useState<{ path: string; value: string } | null>(null)
  const [textErr, setTextErr] = useState('')
  const kit = setupKit({ items: d.items, sudo: p.sudo, lib: !p.prep }, p.name || 'kit')
  const view = draftParts(d, p.show ?? EMPTY)
  const nC = view.parts.filter((x) => !x.gone && x.group !== 'toml').length + view.mcp.filter((m) => !m.gone).length
  const nP = KIT_AGENTS.reduce((n, g) => n + agentPicks(d, g), 0)
  const openText = (path: string) =>
    d.put[path] !== undefined || !p.kit
      ? setText({ path, value: d.put[path] ?? '' })
      : void p.client.call(p.src, 'kit.file', { name: p.kit.name, path }).then(
          (r) => setText({ path, value: dec(r.data) }),
          (e: unknown) => setTextErr(msg(e)),
        )
  return (
    <>
      {p.head}
      <div className="hf">
        <label htmlFor="ke-d">
          {t('kits.editDesc')} <span className="req">{t('prep.optional')}</span>
        </label>
        <input
          id="ke-d"
          value={d.desc}
          aria-label={t('kits.editDesc')}
          onChange={(e) => {
            const v = e.target.value
            set((x) => ({ ...x, desc: v }))
          }}
        />
      </div>
      <div className="hf">
        <span className="lbl">{t('kits.newFor')}</span>
        <span className="kit-pick">
          {KIT_AGENTS.map((g) => (
            <label
              key={g}
              className="chk"
            >
              <input
                type="checkbox"
                checked={d.agents.includes(g)}
                onChange={() => set((x) => toggleAgent(x, g))}
              />
              <span>{AGENT_NAME[g]}</span>
            </label>
          ))}
        </span>
      </div>
      <Seg
        name="ke-sec"
        value={sec}
        onChange={setSec}
        options={[
          { value: 'tools', label: `${t('ke.sec.tools')} · ${kit.items.length}` },
          { value: 'plug', label: `${t('ke.sec.plug')} · ${nP}` },
          { value: 'parts', label: `${t('kits.parts')} · ${nC}` },
        ]}
      />
      {sec === 'tools' && toolsSec(p, kit, { open, setOpen, q, setQ })}
      {sec === 'plug' && (
        <PlugSec
          p={p}
          a={a}
          setAg={setAg}
          open={open}
          setOpen={setOpen}
        />
      )}
      {sec === 'parts' && (
        <PartsSec
          p={p}
          view={view}
          open={open}
          setOpen={setOpen}
          openText={openText}
          setAdding={setAdding}
        />
      )}
      {textErr && <small className="err">{textErr}</small>}
      {text && (
        <TextDialog
          path={text.path}
          value={text.value}
          close={() => setText(null)}
          done={(v) => (set((x) => ({ ...x, put: { ...x.put, [text.path]: v } })), setText(null))}
        />
      )}
      {adding === 'host' && (
        <FromHost
          client={p.client}
          at={d.fromHost}
          close={() => setAdding(null)}
          add={(x) => (set((y) => ({ ...y, fromHost: x })), setAdding(null))}
        />
      )}
      {adding === 'kit' && (
        <FromKit
          client={p.client}
          src={p.src}
          kits={p.others.filter((k) => !k.missing)}
          close={() => setAdding(null)}
          add={(x) => (set((y) => addTake(y, x)), setAdding(null))}
        />
      )}
      {adding === 'write' && (
        <WritePart
          close={() => setAdding(null)}
          add={(path, v) => (set((y) => ({ ...y, put: { ...y.put, [path]: v } })), setAdding(null))}
        />
      )}
    </>
  )
}

type Fold = { open: Set<string>; setOpen: (f: (s: Set<string>) => Set<string>) => void }

// Tools: Prepare server's groups (a library kit's without Required), each item a row; Prepare server adds My kits.
function toolsSec(
  p: KitEditorProps,
  kit: ReturnType<typeof setupKit>,
  f: Fold & { q: string; setQ: (q: string) => void },
) {
  const ql = f.q.trim().toLowerCase(),
    on = new Set(kit.items),
    picked = new Set(p.d.items),
    own = ownInstall(p.d)
  const row = (i: SetupId) => {
    const by = kit.why[i],
      x: { how: (typeof SETUP_ITEMS)[SetupId]['how']; deps?: readonly string[] } = SETUP_ITEMS[i],
      na = dropped(i, picked)
    const req = (!!p.prep && i === 'git') || (i === 'sudo' && !!p.sudo)
    const fixed = req || !!by || (own && inScript(i) && !picked.has(i))
    const lit = on.has(i) && !na
    const from = p.prep?.from.get(i)
    const cmds = !na && !own, // a hand-written install.sh keeps its own commands
      shown = cmds && f.open.has(`t:${i}`)
    return (
      <div key={i}>
        <label className={`alias${fixed || na ? ' off' : ''}${na ? ' na' : ''}`}>
          <input
            type="checkbox"
            checked={lit}
            disabled={fixed || na}
            onChange={() => p.set((d) => ({ ...d, items: [...tog(new Set(d.items), i)] }))}
          />
          <span className="who">
            <span className="nm trunc">{i}</span>
            <span className="addr">
              {i === 'floorplan' && na ? t('prep.kit.needsClaude') : t(`prep.item.${i}`)}
              {i === 'docker' && <span className="w"> {t('prep.item.dockerRisk')}</span>}
            </span>
          </span>
          <span className="tags">
            {REC.has(i) && recBadge()}
            {req && <span className="badge">{t('prep.req')}</span>}
            {by && <span className="badge">{t('prep.kit.for', { list: by.join(', ') })}</span>}
            {from && <span className="badge">{t('prep.kit.from', { kit: from.join(', ') })}</span>}
            {lit && x.deps?.some((dep) => !ROWS.has(dep)) && (
              <span className="badge">+ {x.deps.filter((dep) => !ROWS.has(dep)).join(', ')}</span>
            )}
            {howBadge(t(`prep.how.${x.how}`))}
            {lit && setupLines(cmdOf(p.d, i, 'setup')).length > 0 && <span className="badge">{t('ke.t.badge')}</span>}
            {cmds && (
              <button
                type="button"
                className="sm ghost"
                aria-expanded={shown}
                onClick={(e) => (e.preventDefault(), f.setOpen((s) => tog(s, `t:${i}`)))}
              >
                {`${t('ke.t.opts')} ${shown ? '▾' : '›'}`}
              </button>
            )}
          </span>
        </label>
        {shown && (
          <div className="alias-sub ke-tool">
            {cmdField(p, i, 'install')}
            {cmdField(p, i, 'setup')}
            <small className="dim">{t('ke.t.askNote')}</small>
          </div>
        )}
      </div>
    )
  }
  const hostd = (
    <label
      key="hostd"
      className="alias off"
    >
      <input
        type="checkbox"
        checked
        disabled
      />
      <span className="who">
        <span className="nm trunc">hostd</span>
        <span className="addr">{t('prep.item.hostd')}</span>
      </span>
      <span className="tags">
        <span className="badge">{t('prep.req')}</span>
        {howBadge(t('prep.how.mac'))}
      </span>
    </label>
  )
  return (
    <>
      <div className="tools-bar">
        <div className="search-box">
          <input
            className="mono"
            value={f.q}
            placeholder={t('prep.kit.search')}
            aria-label={t('prep.kit.search')}
            onChange={(e) => f.setQ(e.target.value)}
          />
        </div>
        {p.bar}
      </div>
      {own && <small className="dim">{t('ke.ownInstall')}</small>}
      {GROUPS.filter(([g]) => p.prep || g !== 'req').map(([g, ids]) => {
        const hit = ids.filter((i) => !ql || i.includes(ql))
        if (!hit.length) return null
        return (
          <Group
            key={g}
            name={t(`prep.grp.${g}`)}
            count={t('prep.kit.count', { n: ids.filter((i) => i === 'hostd' || on.has(i)).length, m: ids.length })}
            shown={f.open.has(g) || !!ql}
            locked={!!ql}
            toggle={() => f.setOpen((s) => tog(s, g))}
          >
            {hit.map((i) => (i === 'hostd' ? hostd : row(i)))}
          </Group>
        )
      })}
      {!ql && p.mine}
    </>
  )
}

// A tool's Install or Setup line: duckdock's until the human changes it; Reset puts duckdock's back.
function cmdField(p: KitEditorProps, i: SetupId, f: CmdField) {
  const v = cmdOf(p.d, i, f),
    id = `ke-c-${i}-${f}`
  const set = (x: string) => p.set((d) => setCmd(d, i, f, x))
  const help =
    f === 'install'
      ? t(SETUP_ITEMS[i].by === 'pkg' ? 'ke.t.instPkg' : 'ke.t.instHelp')
      : t(setupLine(i, KIT_AGENTS) ? 'ke.t.ours' : 'ke.t.setupHelp')
  return (
    <div className="hf">
      <div className="ke-cmd-h">
        <label htmlFor={id}>{t(f === 'install' ? 'ke.t.inst' : 'ke.t.setup')}</label>
        {cmdChanged(p.d, i, f) && (
          <>
            <span className="badge">{t('ke.t.changed')}</span>
            <button
              type="button"
              className="sm ghost"
              onClick={() => p.set((d) => resetCmd(d, i, f))}
            >
              {t('ke.t.reset')}
            </button>
          </>
        )}
      </div>
      {f === 'setup' ? (
        <textarea
          id={id}
          className="mono ke-cmd"
          rows={Math.max(1, v.split('\n').length)}
          value={v}
          placeholder={t('ke.t.setupPh')}
          spellCheck={false}
          onChange={(e) => set(e.target.value)}
        />
      ) : (
        <input
          id={id}
          className="mono"
          value={v}
          spellCheck={false}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <small className="dim">{help}</small>
    </div>
  )
}

// Skills and plugins: an agent's marketplaces on the reading host (askrubberduck first), a marketplace's plugins (by
// reference), a plugin's skills (files), and the host's own skills (files).
function PlugSec({
  p,
  a,
  setAg,
  open,
  setOpen,
}: { p: KitEditorProps; a: AgentKind; setAg: (a: AgentKind) => void } & Fold) {
  const { d, set } = p
  const host = d.read
  const mk = useMarkets(p.client, host, a, true)
  const tr = AGENT_TRAITS[a]
  const what = useCapturable(p.client, tr.capture ? host : '', a)
  const [mp, setMp] = useState('')
  const [mpErr, setMpErr] = useState('')
  const plug = plugAgent(a)
  const lbl = (s: string) => <span className="lbl">{s}</span>
  const fold = (k: string) => setOpen((s) => tog(s, k))
  const skRow = (s: string, on: boolean, inPl: boolean, flip: () => void) => (
    <label
      key={s}
      className={`alias${inPl ? ' off' : ''}`}
    >
      <input
        type="checkbox"
        checked={on || inPl}
        disabled={inPl}
        onChange={flip}
      />
      <span className="who">
        <span className="nm trunc">{s}</span>
        {inPl ? (
          <span className="addr">{t('ke.inPlugin')}</span>
        ) : (
          on && <span className="addr mono trunc">{`skills/${s}/`}</span>
        )}
      </span>
      <span className="tags">
        {recSkill(s) && recBadge()}
        {on && !inPl && howBadge(t('ke.file'))}
      </span>
    </label>
  )
  const mSkills = (m: Marketplace, pl: MarketPlugin, inPl: boolean) =>
    pl.skills.map((s) =>
      skRow(s, marketSkillOn(d, a, m.name, pl.name, s), inPl, () => set((x) => toggleMarketSkill(x, a, m, pl.name, s))),
    )
  const plRow = (m: Marketplace, pl: MarketPlugin) => {
    const k = `${a}/${m.name}/${pl.name}`,
      on = pluginOn(d, a, m.name, pl.name),
      shown = open.has(k)
    const nf = pl.skills.filter((s) => marketSkillOn(d, a, m.name, pl.name, s)).length
    return (
      <div key={pl.name}>
        <label className="alias">
          <input
            type="checkbox"
            checked={on}
            onChange={() => set((x) => togglePlugin(x, a, m, pl.name))}
          />
          <span className="who">
            <span className="nm trunc">{pl.name}</span>
            {pl.description && <span className="addr">{pl.description}</span>}
            {on && <span className="addr mono trunc">{`${pl.name}@${m.name}`}</span>}
          </span>
          <span className="tags">
            {recPlugin(a, pl.name) && recBadge()}
            {on ? howBadge(t('ke.byRef')) : nf ? howBadge(t('ke.files', { n: nf })) : null}
            {!!pl.skills.length && (
              <button
                type="button"
                className="sm ghost"
                aria-expanded={shown}
                onClick={(e) => (e.preventDefault(), fold(k))}
              >
                {`${t('ke.skillsN', { n: pl.skills.length })} ${shown ? '▾' : '›'}`}
              </button>
            )}
          </span>
        </label>
        {shown && <div className="alias-sub">{mSkills(m, pl, on)}</div>}
      </div>
    )
  }
  const mGroup = (m: Marketplace) => {
    const k = `${a}/${m.name}`,
      pls = m.plugins ?? []
    return (
      <Group
        key={m.name}
        name={
          <>
            {m.name}
            <span className="dim small mono trunc">{m.source ?? t('ke.mp.withAgent', { agent: AGENT_NAME[a] })}</span>
            {mk.added(m.name) && <span className="badge ok">{t('ke.mp.added')}</span>}
          </>
        }
        count={t('prep.kit.count', { n: pls.filter((x) => pluginOn(d, a, m.name, x.name)).length, m: pls.length })}
        shown={open.has(k)}
        toggle={() => (!open.has(k) && m.plugins === null && !m.error && mk.read(m), fold(k))}
      >
        {m.error && <small className="err">{m.error}</small>}
        {pls.length
          ? pls.map((x) => (plug ? plRow(m, x) : mSkills(m, x, false)))
          : !m.error && (
              <div className="alias-sub">
                <small className="dim">{t('ke.mp.readLater')}</small>
              </div>
            )}
        {!m.connected && plug && (
          <div className="alias-sub">
            <small className="dim">{t('ke.mp.offNote')}</small>
          </div>
        )}
      </Group>
    )
  }
  const skills = duckSkillsFirst(what?.skills ?? [])
  const fromHost = (
    <>
      {lbl(t('kits.addHostTitle'))}
      <Group
        name={
          <>
            {t('ke.onHost', { host })}
            {what && <span className="dim small mono trunc">{what.dir}</span>}
          </>
        }
        count={t('prep.kit.count', { n: d.hostSkills[a]?.length ?? 0, m: skills.length })}
        shown={open.has(`${a}/host`)}
        toggle={() => fold(`${a}/host`)}
      >
        {skills.map((s) => skRow(s, !!d.hostSkills[a]?.includes(s), false, () => set((x) => toggleHostSkill(x, a, s))))}
        <div className="alias-sub">
          <small className="dim">{t('ke.hostNote')}</small>
        </div>
      </Group>
    </>
  )
  const list = mk.list ?? []
  const duck = list.filter((m) => m.name === DUCK_MARKET)
  const rest = list.filter((m) => m.name !== DUCK_MARKET)
  const addMp = () => {
    const v = marketOfSource(mp)
    if (!v) return setMpErr(t('ke.mp.addHint'))
    setMpErr('')
    void mk.add(v).then(
      (m) => (setMp(''), setOpen((s) => new Set([...s, `${a}/${m.name}`]))),
      (e: unknown) => setMpErr(msg(e)),
    )
  }
  return (
    <>
      <div className="ke-bar">
        <Seg
          name="ke-ag"
          value={a}
          onChange={setAg}
          options={KIT_AGENTS.map((g) => ({
            value: g,
            label: agentPicks(d, g) ? `${AGENT_NAME[g]} · ${agentPicks(d, g)}` : AGENT_NAME[g],
            disabled: !d.agents.includes(g),
            ...(!d.agents.includes(g) && { title: t('ke.notFor', { agent: AGENT_NAME[g] }) }),
          }))}
        />
        <span className="grow" />
        {p.hosts ? (
          <>
            <span className="dim small">{t('ke.readOn')}</span>
            <Seg
              name="ke-host"
              value={host}
              onChange={(h) => set((x) => ({ ...x, read: h, market: [], hostSkills: {} }))}
              options={p.hosts.map((h) => ({ value: h, label: h }))}
            />
          </>
        ) : (
          <span className="dim small">{t('ke.readOnFixed', { host })}</span>
        )}
      </div>
      <p className="dim small">{t('ke.legend')}</p>
      {mk.err && <small className="err">{mk.err}</small>}
      {tr.kitNote && <p className="help">{t(tr.kitNote)}</p>}
      {duck.map(mGroup)}
      {tr.plugins?.add === null && (
        <>
          {lbl(t('ke.agyFrom', { host }))}
          {rest.filter((m) => m.connected).map(mGroup)}
        </>
      )}
      {!!tr.plugins?.add && (
        <>
          {lbl(t('ke.conn', { host }))}
          {rest.filter((m) => m.connected).map(mGroup)}
          {lbl(t('ke.off'))}
          {rest.filter((m) => !m.connected).map(mGroup)}
          <div className="hf">
            <label htmlFor="ke-mp">{t('ke.mp.add')}</label>
            <div className="tools-bar">
              <input
                id="ke-mp"
                className="mono"
                value={mp}
                placeholder={t('ke.mp.addPh')}
                spellCheck={false}
                onChange={(e) => setMp(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addMp()}
              />
              <button
                type="button"
                className="sm"
                onClick={addMp}
              >
                {t('kits.add')}
              </button>
            </div>
            <small className={mpErr ? 'err' : 'dim'}>{mpErr || t('ke.mp.addHint')}</small>
          </div>
        </>
      )}
      {tr.capture && fromHost}
    </>
  )
}

const PART_SECS = [
  ['skills', 'ke.part.skills', (g: string) => g === 'skills'],
  ['ac', 'ke.part.ac', (g: string) => g === 'agents' || g === 'commands'],
  ['ins', 'ke.part.ins', (g: string) => g === 'instructions' || g === 'install'],
] as const

// Contents: the kit's parts by group (open at first), its MCP servers, and the adds.
function PartsSec({
  p,
  view,
  open,
  setOpen,
  openText,
  setAdding,
}: {
  p: KitEditorProps
  view: ReturnType<typeof draftParts>
  openText: (path: string) => void
  setAdding: (a: Add) => void
} & Fold) {
  const { d, set } = p
  // codegraph, recommended: the reading host's Claude server, when it has one (Claude's MCP servers only)
  const what = useCapturable(p.client, d.read, 'claude')
  const same = !d.fromHost || (d.fromHost.host === d.read && d.fromHost.agent === 'claude')
  const rec = same && !!what?.mcp.includes('codegraph') && !view.mcp.some((m) => m.n === 'codegraph')
  const canText = (x: DraftPart) =>
    !x.gone && ((!!p.kit && view.have.includes(x.p)) || d.put[textPath(x.p)] !== undefined)
  const row = (
    key: string,
    name: string,
    x: { fresh: boolean; gone: boolean; edited?: boolean },
    rm: () => void,
    txt?: () => void,
  ) => (
    <div
      key={key}
      className={`kit-part${x.gone ? ' gone' : ''}`}
    >
      <span className="mono name">{name}</span>
      {x.fresh && <span className="badge ok">{t('kits.partNew')}</span>}
      {x.gone && <span className="badge">{t('kits.partGone')}</span>}
      {x.edited && <span className="badge">{t('kits.partEdited')}</span>}
      <span className="grow" />
      {txt && (
        <button
          type="button"
          className="ghost sm"
          onClick={txt}
        >
          {t('kits.text')}
        </button>
      )}
      <button
        type="button"
        className={x.gone ? 'ghost sm' : 'x'}
        aria-label={`${x.gone ? t('kits.keepPart') : t('kits.removePart')} ${name}`}
        onClick={rm}
      >
        {x.gone ? t('kits.keepPart') : '✕'}
      </button>
    </div>
  )
  const none = (
    <div className="alias-sub">
      <small className="dim">{t('ke.part.none')}</small>
    </div>
  )
  const grp = (id: string, name: string, n: number, body: ReactNode) => (
    <Group
      key={id}
      name={name}
      count={n}
      shown={!open.has(`p:${id}`)} // open at first: a toggle shuts it
      toggle={() => setOpen((s) => tog(s, `p:${id}`))}
    >
      {body}
    </Group>
  )
  return (
    <>
      {PART_SECS.map(([id, label, is]) => {
        const ps = view.parts.filter((x) => is(x.group))
        return grp(
          id,
          t(label),
          ps.filter((x) => !x.gone).length,
          ps.length
            ? ps.map((x) =>
                row(
                  x.p,
                  x.group === 'skills' ? x.name : x.p,
                  x,
                  () => set((c) => removePart(c, x)),
                  canText(x) ? () => openText(textPath(x.p)) : undefined,
                ),
              )
            : none,
        )
      })}
      {grp(
        'mcp',
        t('kits.partMcp'),
        view.mcp.filter((m) => !m.gone).length,
        <>
          {view.mcp.length ? view.mcp.map((m) => row(m.n, m.n, m, () => set((c) => removeMcp(c, m)))) : none}
          {rec && (
            <div className="kit-part">
              <span className="mono name">codegraph</span>
              <span className="dim small grow">{t('prep.item.codegraph')}</span>
              {recBadge()}
              <button
                type="button"
                className="sm"
                onClick={() =>
                  set((c) => {
                    const picks = c.fromHost?.picks ?? NO_PICKS
                    return {
                      ...c,
                      fromHost: {
                        host: c.read,
                        agent: 'claude',
                        picks: { ...picks, mcp: [...picks.mcp, 'codegraph'] },
                      },
                    }
                  })
                }
              >
                {t('kits.add')}
              </button>
            </div>
          )}
        </>,
      )}
      <div className="kit-add">
        <button
          type="button"
          onClick={() => setAdding('host')}
        >
          {t('kits.addHost')}
        </button>
        <button
          type="button"
          onClick={() => setAdding('kit')}
        >
          {t('kits.addKit')}
        </button>
        <button
          type="button"
          onClick={() => setAdding('write')}
        >
          {t('kits.addWrite')}
        </button>
        {p.kit && (
          <button
            type="button"
            className="ghost"
            onClick={() => openText('kit.toml')}
          >
            kit.toml
          </button>
        )}
      </div>
    </>
  )
}
