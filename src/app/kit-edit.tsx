/** @jsxImportSource react */
// A library kit's editor: its name, description and agents, its parts removed, edited, or added from a host (captured
// there, relayed: kit.edit's merge), from another kit of the library (take) or written here (put). Saving is one
// kit.edit from the version shown. Tools and install.sh show here; they change in a shell (duckdock kit open).
import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../agents.ts'
import { download, uploaded } from '../client/attach.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, KitShow, LibraryKit, Result } from '../protocol.ts'
import { Err, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

type Call = Pick<WsClient, 'call'>
type Group = 'skills' | 'agents' | 'commands' | 'mcp'
export type Picks = Record<Group, string[]>
export const NO_PICKS: Picks = { skills: [], agents: [], commands: [], mcp: [] }
const GROUP_LABEL = {
  skills: 'kits.newSkills',
  agents: 'kits.newAgents',
  commands: 'kits.newCommands',
  mcp: 'kits.partMcp',
} as const satisfies Record<Group, string>

// A check per name, under a check per group (all or none): a capture's (kit.capturable) or another kit's parts.
export function PartPicker({ names, sel, set }: { names: Partial<Picks>; sel: Picks; set: (p: Picks) => void }) {
  const groups = (Object.keys(GROUP_LABEL) as Group[]).filter((g) => names[g]?.length)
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

// A kit path's part: a skill is its dir; the rest are files.
const partOf = (path: string) => (path.startsWith('skills/') ? path.split('/').slice(0, 2).join('/') : path)
const PART_GROUP = (p: string) =>
  p.startsWith('skills/')
    ? 'skills'
    : p.startsWith('agents/')
      ? 'agents'
      : p.startsWith('commands/')
        ? 'commands'
        : p === 'instructions.md'
          ? 'instructions'
          : p === 'install.sh'
            ? 'install'
            : 'toml'
const partName = (p: string) => (p.includes('/') ? p.split('/')[1]!.replace(/\.md$/, '') : p)
// The file the Text button opens for a part.
const textPath = (p: string) => (p.startsWith('skills/') ? `${p}/SKILL.md` : p)
const pathFor = (kind: string, name: string) =>
  kind === 'skills' ? `skills/${name}/SKILL.md` : kind === 'instructions' ? 'instructions.md' : `${kind}/${name}.md`
const enc = (s: string) => new TextEncoder().encode(s).toBase64()
const dec = (b: string) => new TextDecoder().decode(Uint8Array.fromBase64(b))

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
  const [title, setTitle] = useState(kit.title ?? '')
  const [desc, setDesc] = useState(kit.description ?? '')
  const [agents, setAgents] = useState<AgentKind[]>(kit.agents)
  const [drop, setDrop] = useState<string[]>([]) // parts
  const [dropMcp, setDropMcp] = useState<string[]>([])
  const [put, setPut] = useState<Record<string, string>>({}) // path -> text
  const [take, setTake] = useState<{ kit: string; paths: string[]; mcp: string[] }[]>([])
  const [fromHost, setFromHost] = useState<{ host: string; agent: AgentKind; picks: Picks } | null>(null)
  const [adding, setAdding] = useState<Add>(null)
  const [text, setText] = useState<{ path: string; value: string } | null>(null)
  const s = useSave()
  useEffect(() => void s.go(() => client.call(src, 'kit.show', { name: kit.name }).then(setShow)), [])

  const toggle = <T,>(l: T[], x: T) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x])
  const openText = (path: string) =>
    put[path] !== undefined
      ? setText({ path, value: put[path]! })
      : void s.go(() =>
          client.call(src, 'kit.file', { name: kit.name, path }).then((r) => setText({ path, value: dec(r.data) })),
        )
  const added = [
    ...Object.keys(put).filter((p) => !show?.files.some((f) => f.path === p)),
    ...take.flatMap((x) => x.paths),
    ...(fromHost
      ? [
          ...fromHost.picks.skills.map((n) => `skills/${n}`),
          ...fromHost.picks.agents.map((n) => `agents/${n}.md`),
          ...fromHost.picks.commands.map((n) => `commands/${n}.md`),
        ]
      : []),
  ].map(partOf)
  const have = [...new Set((show?.files ?? []).map((f) => partOf(f.path)))]
  const parts = [...new Set([...have, ...added])].filter((p) => p !== 'kit.toml')
  const mcp = [...(show?.mcp ?? []), ...take.flatMap((x) => x.mcp), ...(fromHost?.picks.mcp ?? [])].filter(
    (n, i, a) => a.indexOf(n) === i,
  )
  const groups = ['skills', 'agents', 'commands', 'instructions', 'install'] as const

  const save = () =>
    s.go(async () => {
      let merge: string | undefined
      const h = fromHost
      if (h && Object.values(h.picks).some((l) => l.length)) {
        const b = await client.call(h.host, 'kit.capture', {
          agent: h.agent,
          name: kit.name,
          skills: h.picks.skills,
          subagents: h.picks.agents,
          commands: h.picks.commands,
          mcp: h.picks.mcp,
        })
        const data = new Uint8Array(
          await new Blob((await download((...x) => client.call(...x), h.host, b.token)) as BlobPart[]).arrayBuffer(),
        ).toBase64()
        merge = (await uploaded((...x) => client.call(...x), src, { files: [{ name: 'kit', data }] })).files![0]!.token
      }
      const k = await client.call(src, 'kit.edit', {
        name: kit.name,
        base: show!.version,
        ...(title.trim() !== (kit.title ?? '') && { title: title.trim() || null }),
        ...(desc.trim() !== (kit.description ?? '') && { description: desc.trim() || null }),
        ...(agents.join() !== kit.agents.join() && { agents }),
        ...(drop.length && { drop }),
        ...(dropMcp.length && { dropMcp }),
        ...(take.length && { take }),
        ...(merge && { merge }),
        ...(Object.keys(put).length && {
          put: Object.entries(put).map(([path, v]) => ({ path, data: enc(v), x: path === 'install.sh' })),
        }),
      })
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
            onClick={() => (setPut({ ...put, [text.path]: text.value }), setText(null))}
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
        at={fromHost}
        close={() => setAdding(null)}
        add={(x) => (setFromHost(x), setAdding(null))}
      />
    )
  if (adding === 'kit')
    return (
      <FromKit
        client={client}
        src={src}
        kits={lib.filter((k) => k.name !== kit.name && !k.missing)}
        close={() => setAdding(null)}
        add={(x) => {
          const was = take.find((y) => y.kit === x.kit)
          const both = was
            ? { kit: x.kit, paths: [...new Set([...was.paths, ...x.paths])], mcp: [...new Set([...was.mcp, ...x.mcp])] }
            : x
          setTake([...take.filter((y) => y.kit !== x.kit), both])
          setAdding(null)
        }}
      />
    )
  if (adding === 'write')
    return (
      <WritePart
        close={() => setAdding(null)}
        add={(path, v) => (setPut({ ...put, [path]: v }), setAdding(null))}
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
          value={title}
          placeholder={kit.name}
          aria-label={t('kits.newName')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <p className="dim small mono">{t('kits.editFile', { file: `${kit.name}.ddkit` })}</p>
      <div className="field">
        <label>{t('kits.editDesc')}</label>
        <input
          value={desc}
          aria-label={t('kits.editDesc')}
          onChange={(e) => setDesc(e.target.value)}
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
                checked={agents.includes(a)}
                onChange={() => setAgents(toggle(agents, a))}
              />{' '}
              {a}
            </label>
          ))}
        </span>
      </div>
      {show && (
        <div className="kit-parts-edit">
          {groups.map((g) => {
            const ps = parts.filter((p) => PART_GROUP(p) === g)
            if (!ps.length) return null
            return (
              <div key={g}>
                <div className="nav-group">{`${t(`kits.part.${g}`)} · ${ps.length}`}</div>
                {ps.map((p) => {
                  // a part dropped and taken again is a fresh one (the save drops, then takes it whole)
                  const fresh = added.includes(p),
                    gone = drop.includes(p) && !fresh
                  return (
                    <div
                      key={p}
                      className={`kit-part${gone ? ' gone' : ''}`}
                    >
                      <span className="mono name">{partName(p)}</span>
                      {fresh && <span className="badge ok">{t('kits.partNew')}</span>}
                      {gone && <span className="badge">{t('kits.partGone')}</span>}
                      {put[textPath(p)] !== undefined && !fresh && (
                        <span className="badge">{t('kits.partEdited')}</span>
                      )}
                      <span className="grow" />
                      {!gone && (have.includes(p) || put[textPath(p)] !== undefined) && (
                        <button
                          type="button"
                          className="ghost sm"
                          onClick={() => openText(textPath(p))}
                        >
                          {t('kits.text')}
                        </button>
                      )}
                      {fresh ? (
                        <button
                          type="button"
                          className="x"
                          aria-label={`${t('kits.removePart')} ${partName(p)}`}
                          onClick={() => {
                            const { [textPath(p)]: _, ...rest } = put
                            setPut(rest)
                            setTake(take.map((x) => ({ ...x, paths: x.paths.filter((y) => partOf(y) !== p) })))
                            if (fromHost) {
                              const n = partName(p),
                                pk = fromHost.picks
                              setFromHost({
                                ...fromHost,
                                picks: {
                                  ...pk,
                                  skills: pk.skills.filter((x) => x !== n || !p.startsWith('skills/')),
                                  agents: pk.agents.filter((x) => x !== n || !p.startsWith('agents/')),
                                  commands: pk.commands.filter((x) => x !== n || !p.startsWith('commands/')),
                                },
                              })
                            }
                          }}
                        >
                          ✕
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={gone ? 'ghost sm' : 'x'}
                          aria-label={`${gone ? t('kits.keepPart') : t('kits.removePart')} ${partName(p)}`}
                          onClick={() => {
                            const { [textPath(p)]: _, ...rest } = put
                            if (!gone) setPut(rest)
                            setDrop(toggle(drop, p))
                          }}
                        >
                          {gone ? t('kits.keepPart') : '✕'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
          {!!mcp.length && (
            <div>
              <div className="nav-group">{`${t('kits.partMcp')} · ${mcp.length}`}</div>
              {mcp.map((n) => {
                const gone = dropMcp.includes(n),
                  fresh = !show.mcp.includes(n)
                return (
                  <div
                    key={n}
                    className={`kit-part${gone ? ' gone' : ''}`}
                  >
                    <span className="mono name">{n}</span>
                    {fresh && <span className="badge ok">{t('kits.partNew')}</span>}
                    {gone && <span className="badge">{t('kits.partGone')}</span>}
                    <span className="grow" />
                    {fresh ? (
                      <button
                        type="button"
                        className="x"
                        aria-label={`${t('kits.removePart')} ${n}`}
                        onClick={() => {
                          setTake(take.map((x) => ({ ...x, mcp: x.mcp.filter((y) => y !== n) })))
                          if (fromHost)
                            setFromHost({
                              ...fromHost,
                              picks: { ...fromHost.picks, mcp: fromHost.picks.mcp.filter((y) => y !== n) },
                            })
                        }}
                      >
                        ✕
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={gone ? 'ghost sm' : 'x'}
                        aria-label={`${gone ? t('kits.keepPart') : t('kits.removePart')} ${n}`}
                        onClick={() => setDropMcp(toggle(dropMcp, n))}
                      >
                        {gone ? t('kits.keepPart') : '✕'}
                      </button>
                    )}
                  </div>
                )
              })}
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
          disabled={!show || !agents.length || s.busy}
          onClick={() => void save()}
        >
          {t('kits.save')}
        </button>
      </div>
    </Dialog>
  )
}

// The hosts a capture may come from: connected, no hub's member (its hub would be the source).
export const captureHosts = () => state.hosts.filter((h) => h.connected && !h.member?.name).map((h) => h.name)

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
  const hosts = captureHosts()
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
  const paths = [...new Set((show?.files ?? []).map((f) => partOf(f.path)))]
  const of = (g: string) => paths.filter((p) => PART_GROUP(p) === g).map(partName)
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
              names={{ skills: of('skills'), agents: of('agents'), commands: of('commands'), mcp: show.mcp }}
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
              paths: [
                ...picks.skills.map((n) => `skills/${n}`),
                ...picks.agents.map((n) => `agents/${n}.md`),
                ...picks.commands.map((n) => `commands/${n}.md`),
              ],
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
  const okName = kind === 'instructions' || /^[A-Za-z0-9][\w.-]{0,63}$/.test(name)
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
