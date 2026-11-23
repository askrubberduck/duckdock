/** @jsxImportSource react */
// A library kit's editor: its name, description and agents, its parts removed, edited, or added from a host (captured
// there, relayed: kit.edit's merge), from another kit of the library (take) or written here (put). Saving is one
// kit.edit from the version shown. Tools and install.sh show here; they change in a shell (duckdock kit open).
import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../agents.ts'
import {
  addTake,
  captureHosts,
  dec,
  draftOf,
  draftParts,
  kitPicks,
  type KitDraft,
  NO_PICKS,
  PART_GROUPS,
  PART_NAME,
  pathFor,
  type PartGroup,
  type Picks,
  picksPaths,
  removeMcp,
  removePart,
  saveDraft,
  textPath,
  toggleAgent,
} from '../client/kit-edit.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, KitShow, LibraryKit, Result } from '../protocol.ts'
import { Err, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

type Call = Pick<WsClient, 'call'>
const GROUP_LABEL = {
  skills: 'kits.newSkills',
  agents: 'kits.newAgents',
  commands: 'kits.newCommands',
  mcp: 'kits.partMcp',
} as const satisfies Record<PartGroup, string>

// A check per name, under a check per group (all or none): a capture's (kit.capturable) or another kit's parts.
export function PartPicker({ names, sel, set }: { names: Partial<Picks>; sel: Picks; set: (p: Picks) => void }) {
  const groups = (Object.keys(GROUP_LABEL) as PartGroup[]).filter((g) => names[g]?.length)
  if (!groups.length) return <p className="dim small">{t('kits.nothingThere')}</p>
  return (
    <ul className="kit-tree">
      {groups.map((g) => {
        const all = names[g]!
        const on = sel[g]
        return (
          <li key={g}>
            <label className="check">
              <input
                type="checkbox"
                checked={on.length === all.length}
                ref={(el) => void (el && (el.indeterminate = !!on.length && on.length < all.length))}
                onChange={(e) => set({ ...sel, [g]: e.target.checked ? all : [] })}
              />{' '}
              {`${t(GROUP_LABEL[g])} · ${on.length}/${all.length}`}
            </label>
            <ul className="kit-tree sub">
              {all.map((n) => (
                <li key={n}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={on.includes(n)}
                      onChange={(e) => set({ ...sel, [g]: e.target.checked ? [...on, n] : on.filter((x) => x !== n) })}
                    />{' '}
                    <span className="mono">{n}</span>
                  </label>
                </li>
              ))}
            </ul>
          </li>
        )
      })}
    </ul>
  )
}

type Add = null | 'host' | 'kit' | 'write'

export function KitEdit({
  client,
  src,
  kit,
  lib,
  close,
  done,
}: {
  client: Call
  src: string
  kit: LibraryKit
  lib: LibraryKit[]
  close: () => void
  done: (name: string) => void
}) {
  const [show, setShow] = useState<KitShow>()
  const [d, setD] = useState<KitDraft>(() => draftOf(kit))
  const [adding, setAdding] = useState<Add>(null)
  const [text, setText] = useState<{ path: string; value: string } | null>(null)
  const s = useSave()
  useEffect(() => void s.go(() => client.call(src, 'kit.show', { name: kit.name }).then(setShow)), [])
  const call = ((...x: Parameters<Call['call']>) => client.call(...x)) as Call['call']

  const openText = (path: string) =>
    d.put[path] !== undefined
      ? setText({ path, value: d.put[path]! })
      : void s.go(() =>
          client.call(src, 'kit.file', { name: kit.name, path }).then((r) => setText({ path, value: dec(r.data) })),
        )
  const view = show && draftParts(d, show)
  const save = () =>
    s.go(async () => {
      const k = await saveDraft(call, src, kit, show!, d)
      done(k.name)
      close()
    })

  if (text)
    return (
      <Dialog
        className="kit-edit wide"
        onClose={() => setText(null)}
      >
        <h3 className="mono">{text.path}</h3>
        <textarea
          className="mono kit-text"
          value={text.value}
          aria-label={text.path}
          onChange={(e) => setText({ ...text, value: e.target.value })}
        />
        <div className="actions">
          <button
            type="button"
            onClick={() => setText(null)}
          >
            {t('common.cancel')}
          </button>
          <span className="grow" />
          <button
            type="button"
            className="primary"
            onClick={() => (setD({ ...d, put: { ...d.put, [text.path]: text.value } }), setText(null))}
          >
            {t('kits.done')}
          </button>
        </div>
      </Dialog>
    )
  if (adding === 'host')
    return (
      <FromHost
        client={client}
        at={d.fromHost}
        close={() => setAdding(null)}
        add={(x) => (setD({ ...d, fromHost: x }), setAdding(null))}
      />
    )
  if (adding === 'kit')
    return (
      <FromKit
        client={client}
        src={src}
        kits={lib.filter((k) => k.name !== kit.name && !k.missing)}
        close={() => setAdding(null)}
        add={(x) => (setD(addTake(d, x)), setAdding(null))}
      />
    )
  if (adding === 'write')
    return (
      <WritePart
        close={() => setAdding(null)}
        add={(path, v) => (setD({ ...d, put: { ...d.put, [path]: v } }), setAdding(null))}
      />
    )
  return (
    <Dialog
      className="kit-edit wide"
      onClose={close}
    >
      <h3>{t('kits.editTitle', { name: kit.title ?? kit.name })}</h3>
      <div className="field">
        <label>{t('kits.newName')}</label>
        <input
          value={d.title}
          placeholder={kit.name}
          aria-label={t('kits.newName')}
          onChange={(e) => setD({ ...d, title: e.target.value })}
        />
      </div>
      <p className="dim small mono">{t('kits.editFile', { file: `${kit.name}.ddkit` })}</p>
      <div className="field">
        <label>{t('kits.editDesc')}</label>
        <input
          value={d.desc}
          aria-label={t('kits.editDesc')}
          onChange={(e) => setD({ ...d, desc: e.target.value })}
        />
      </div>
      <div className="field">
        <label>{t('kits.newFor')}</label>
        <span className="kit-pick">
          {KIT_AGENTS.map((a) => (
            <label
              key={a}
              className="check"
            >
              <input
                type="checkbox"
                checked={d.agents.includes(a)}
                onChange={() => setD(toggleAgent(d, a))}
              />{' '}
              {a}
            </label>
          ))}
        </span>
      </div>
      {show && view && (
        <div className="kit-parts-edit">
          {PART_GROUPS.map((g) => {
            const ps = view.parts.filter((x) => x.group === g)
            if (!ps.length) return null
            return (
              <div key={g}>
                <div className="nav-group">{`${t(`kits.part.${g}`)} · ${ps.length}`}</div>
                {ps.map((x) => (
                  <div
                    key={x.p}
                    className={`kit-part${x.gone ? ' gone' : ''}`}
                  >
                    <span className="mono name">{x.name}</span>
                    {x.fresh && <span className="badge ok">{t('kits.partNew')}</span>}
                    {x.gone && <span className="badge">{t('kits.partGone')}</span>}
                    {x.edited && <span className="badge">{t('kits.partEdited')}</span>}
                    <span className="grow" />
                    {!x.gone && (view.have.includes(x.p) || d.put[textPath(x.p)] !== undefined) && (
                      <button
                        type="button"
                        className="ghost sm"
                        onClick={() => openText(textPath(x.p))}
                      >
                        {t('kits.text')}
                      </button>
                    )}
                    <button
                      type="button"
                      className={x.gone ? 'ghost sm' : 'x'}
                      aria-label={`${x.gone ? t('kits.keepPart') : t('kits.removePart')} ${x.name}`}
                      onClick={() => setD(removePart(d, x))}
                    >
                      {x.gone ? t('kits.keepPart') : '✕'}
                    </button>
                  </div>
                ))}
              </div>
            )
          })}
          {!!view.mcp.length && (
            <div>
              <div className="nav-group">{`${t('kits.partMcp')} · ${view.mcp.length}`}</div>
              {view.mcp.map((m) => (
                <div
                  key={m.n}
                  className={`kit-part${m.gone ? ' gone' : ''}`}
                >
                  <span className="mono name">{m.n}</span>
                  {m.fresh && <span className="badge ok">{t('kits.partNew')}</span>}
                  {m.gone && <span className="badge">{t('kits.partGone')}</span>}
                  <span className="grow" />
                  <button
                    type="button"
                    className={m.gone ? 'ghost sm' : 'x'}
                    aria-label={`${m.gone ? t('kits.keepPart') : t('kits.removePart')} ${m.n}`}
                    onClick={() => setD(removeMcp(d, m))}
                  >
                    {m.gone ? t('kits.keepPart') : '✕'}
                  </button>
                </div>
              ))}
            </div>
          )}
          {!!show.tools.length && <p className="dim small">{t('kits.toolsShown', { names: show.tools.join(', ') })}</p>}
        </div>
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
        <button
          type="button"
          className="ghost"
          onClick={() => openText('kit.toml')}
        >
          kit.toml
        </button>
      </div>
      <p className="dim small">{t('kits.editHint')}</p>
      <Err e={s.err} />
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!show || !d.agents.length || s.busy}
          onClick={() => void save()}
        >
          {t('kits.save')}
        </button>
      </div>
    </Dialog>
  )
}

// A host's agent's parts, a check each (kit.capturable).
export function useCapturable(client: Call, host: string, agent: AgentKind) {
  const [what, setWhat] = useState<Result<'kit.capturable'>>()
  useEffect(
    () => void (host && client.call(host, 'kit.capturable', { agent }).then(setWhat, () => setWhat(undefined))),
    [host, agent],
  )
  return what
}

function FromHost({
  client,
  at,
  close,
  add,
}: {
  client: Call
  at: { host: string; agent: AgentKind; picks: Picks } | null
  close: () => void
  add: (x: { host: string; agent: AgentKind; picks: Picks }) => void
}) {
  const hosts = captureHosts(state.hosts)
  const [host, setHost] = useState(at?.host ?? (hosts.includes('local') ? 'local' : (hosts[0] ?? '')))
  const [agent, setAgent] = useState<AgentKind>(at?.agent ?? 'claude')
  const [picks, setPicks] = useState<Picks>(at?.picks ?? NO_PICKS)
  const what = useCapturable(client, host, agent)
  return (
    <Dialog
      className="kit-edit"
      onClose={close}
    >
      <h3>{t('kits.addHostTitle')}</h3>
      <div className="field">
        <label>{t('kits.newHost')}</label>
        <Seg
          name="kit-add-host"
          value={host}
          onChange={(h) => (setHost(h), setPicks(NO_PICKS))}
          options={hosts.map((h) => ({ value: h, label: h }))}
        />
      </div>
      <div className="field">
        <label>{t('kits.newAgent')}</label>
        <Seg
          name="kit-add-agent"
          value={agent}
          onChange={(a) => (setAgent(a), setPicks(NO_PICKS))}
          options={KIT_AGENTS.map((a) => ({ value: a, label: a }))}
        />
      </div>
      {what && <p className="dim small mono">{what.dir}</p>}
      {what && (
        <PartPicker
          names={{ skills: what.skills, agents: what.agents, commands: what.commands, mcp: what.mcp }}
          sel={picks}
          set={setPicks}
        />
      )}
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!Object.values(picks).some((l) => l.length)}
          onClick={() => add({ host, agent, picks })}
        >
          {t('kits.add')}
        </button>
      </div>
    </Dialog>
  )
}

function FromKit({
  client,
  src,
  kits,
  close,
  add,
}: {
  client: Call
  src: string
  kits: LibraryKit[]
  close: () => void
  add: (x: { kit: string; paths: string[]; mcp: string[] }) => void
}) {
  const [name, setName] = useState(kits[0]?.name ?? '')
  const [show, setShow] = useState<KitShow>()
  const [picks, setPicks] = useState<Picks>(NO_PICKS)
  const s = useSave()
  useEffect(
    () =>
      void (name && s.go(() => client.call(src, 'kit.show', { name }).then((x) => (setShow(x), setPicks(NO_PICKS))))),
    [name],
  )
  return (
    <Dialog
      className="kit-edit"
      onClose={close}
    >
      <h3>{t('kits.addKitTitle')}</h3>
      {!kits.length ? (
        <p className="dim">{t('kits.noOther')}</p>
      ) : (
        <>
          <div className="field">
            <label>{t('kits.pickKit')}</label>
            <select
              value={name}
              aria-label={t('kits.pickKit')}
              onChange={(e) => setName(e.target.value)}
            >
              {kits.map((k) => (
                <option
                  key={k.name}
                  value={k.name}
                >
                  {k.title ?? k.name}
                </option>
              ))}
            </select>
          </div>
          {show && (
            <PartPicker
              names={kitPicks(show)}
              sel={picks}
              set={setPicks}
            />
          )}
        </>
      )}
      <Err e={s.err} />
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!Object.values(picks).some((l) => l.length)}
          onClick={() =>
            add({
              kit: name,
              paths: picksPaths(picks),
              mcp: picks.mcp,
            })
          }
        >
          {t('kits.add')}
        </button>
      </div>
    </Dialog>
  )
}

// A part written here, or read from a file on this computer: a skill's SKILL.md, an agent, a command, the instructions.
function WritePart({ close, add }: { close: () => void; add: (path: string, text: string) => void }) {
  const [kind, setKind] = useState<'skills' | 'agents' | 'commands' | 'instructions'>('skills')
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const okName = kind === 'instructions' || PART_NAME.test(name)
  return (
    <Dialog
      className="kit-edit wide"
      onClose={close}
    >
      <h3>{t('kits.addWriteTitle')}</h3>
      <div className="field">
        <label>{t('kits.addKind')}</label>
        <Seg
          name="kit-write-kind"
          value={kind}
          onChange={setKind}
          options={(['skills', 'agents', 'commands', 'instructions'] as const).map((k) => ({
            value: k,
            label: t(`kits.part.${k}`),
          }))}
        />
      </div>
      {kind !== 'instructions' && (
        <div className="field">
          <label>{t('kits.newName')}</label>
          <input
            className="mono"
            value={name}
            aria-label={t('kits.newName')}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      )}
      <div className="field">
        <label>{t('kits.addFile')}</label>
        <input
          type="file"
          accept=".md,text/markdown,text/plain"
          aria-label={t('kits.addFile')}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (!f) return
            if (!name && kind !== 'instructions') setName(f.name.replace(/\.md$/i, '').replace(/^SKILL$/, ''))
            void f.text().then(setText)
          }}
        />
      </div>
      <textarea
        className="mono kit-text"
        value={text}
        placeholder={kind === 'skills' ? `---\nname: ${name || 'my-skill'}\ndescription: …\n---\n` : ''}
        aria-label={t('kits.addText')}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!okName || !text.trim()}
          onClick={() => add(pathFor(kind, name), text)}
        >
          {t('kits.add')}
        </button>
      </div>
    </Dialog>
  )
}
