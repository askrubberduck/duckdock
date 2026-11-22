/** @jsxImportSource react */
// The kits page's dialogs. Import: a .ddkit read first (kit.put dry), with what it would replace and what in it looks
// like a key, then put (from import), or under another name. New kit: a host's agent's skills, agents and commands
// (kit.capturable), captured there (kit.capture), relayed and put on the source (from pack: a key refuses it).
import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../agents.ts'
import { download, uploaded } from '../client/attach.ts'
import { kitSlug } from '../client/kit-look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, LibraryKit, Result } from '../protocol.ts'
import { Err, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

const short = (v: string) => v.slice(0, 4)
type Call = Pick<WsClient, 'call'>

export function KitImport({
  client,
  src,
  file,
  close,
  done,
}: {
  client: Call
  src: string
  file: { name: string; data: string }
  close: () => void
  done: (name: string) => void
}) {
  const [token, setToken] = useState<string>()
  const [peek, setPeek] = useState<Result<'kit.put'>>()
  const [as, setAs] = useState<string | null>(null) // another name, while asked
  const s = useSave()
  useEffect(
    () =>
      void s.go(async () => {
        const up = await uploaded((...x) => client.call(...x), src, { files: [{ name: file.name, data: file.data }] })
        const tk = up.files![0]!.token
        setToken(tk)
        setPeek(await client.call(src, 'kit.put', { token: tk, from: 'import', dry: true }))
      }),
    [],
  )
  const go = (name?: string) =>
    s.go(async () => {
      const k = await client.call(src, 'kit.put', { token: token!, from: 'import', ...(name && { as: name }) })
      done(k.name)
      close()
    })
  const k = peek
  return (
    <Dialog
      className="kit-import"
      onClose={close}
    >
      <h3>{t('kits.importTitle', { file: file.name })}</h3>
      <Err e={s.err} />
      {k && (
        <>
          <div className="kit-parts">
            {!!k.parts.skills && <span className="badge">{t('kits.skills', { n: k.parts.skills })}</span>}
            {!!k.parts.agents && <span className="badge">{t('kits.agents', { n: k.parts.agents })}</span>}
            {!!k.parts.commands && <span className="badge">{t('kits.commands', { n: k.parts.commands })}</span>}
            {!!k.parts.instructions && (
              <span className="badge">{t('kits.instructions', { n: k.parts.instructions })}</span>
            )}
          </div>
          <p className="dim small">
            {t('kits.importMeta', { name: k.name, v: short(k.version), agents: k.agents.join(', ') })}
          </p>
          {!!k.exec && <p className="dim small">{t('kits.execHint')}</p>}
          {k.replaces && (
            <div className="banner">
              {t('kits.replaces', {
                name: k.name,
                v: k.replaces.version ? short(k.replaces.version) : '—',
                hosts:
                  k.replaces.hosts === null
                    ? t('kits.hostsNone')
                    : k.replaces.hosts === 'all'
                      ? t('kits.all')
                      : k.replaces.hosts.join(', '),
              })}
            </div>
          )}
          {k.warnings?.map((w) => (
            <div
              key={w}
              className="banner warn"
            >
              {t('kits.keyWarn', { at: w })}
            </div>
          ))}
          <p className="dim small">{t('kits.importHint')}</p>
        </>
      )}
      {as !== null && (
        <input
          className="mono"
          value={as}
          placeholder={t('kits.otherName')}
          aria-label={t('kits.otherName')}
          onChange={(e) => setAs(e.target.value)}
        />
      )}
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        {k?.replaces && (
          <button
            type="button"
            className="ghost"
            disabled={as !== null && !as.trim()}
            onClick={() => (as === null ? setAs(`${k.name}-2`) : void go(as.trim()))}
          >
            {as === null ? t('kits.importAs') : t('kits.importAsGo', { name: as.trim() || '…' })}
          </button>
        )}
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!k}
          onClick={() => void go()}
        >
          {t('kits.importGo')}
        </button>
      </div>
    </Dialog>
  )
}

export function KitNew({
  client,
  src,
  taken,
  close,
  done,
}: {
  client: Call
  src: string
  taken: string[] // the library's names: a new kit takes none of them
  close: () => void
  done: (name: string) => void
}) {
  const hosts = state.hosts.filter((h) => h.connected && !h.member?.name).map((h) => h.name)
  const [host, setHost] = useState(hosts.includes('local') ? 'local' : (hosts[0] ?? ''))
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [what, setWhat] = useState<Result<'kit.capturable'>>()
  const [pick, setPick] = useState({ skills: true, agents: true, commands: false, mcp: false })
  const [kitAgents, setKitAgents] = useState<AgentKind[]>([...KIT_AGENTS])
  const [name, setName] = useState('')
  const s = useSave()
  useEffect(
    () => void (host && client.call(host, 'kit.capturable', { agent }).then(setWhat, () => setWhat(undefined))),
    [host, agent],
  )
  const slug = kitSlug(name)
  const go = () =>
    s.go(async () => {
      if (taken.includes(slug)) throw new Error(t('kits.newTaken', { name: slug }))
      const b = await client.call(host, 'kit.capture', {
        agent,
        name: slug,
        ...(name.trim() !== slug && { title: name.trim() }),
        agents: kitAgents,
        skills: pick.skills ? (what?.skills ?? []) : [],
        subagents: pick.agents ? (what?.agents ?? []) : [],
        commands: pick.commands ? (what?.commands ?? []) : [],
        mcp: pick.mcp ? (what?.mcp ?? []) : [],
      })
      const parts = await download((...x) => client.call(...x), host, b.token)
      const data = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()).toBase64()
      const up = await uploaded((...x) => client.call(...x), src, { files: [{ name: 'kit', data }] })
      const k = await client.call(src, 'kit.put', { token: up.files![0]!.token, from: 'pack' })
      done(k.name)
      close()
    })
  const row = (k: 'skills' | 'agents' | 'commands' | 'mcp', label: string, names: string[] = []) => (
    <li>
      <label className="check">
        <input
          type="checkbox"
          checked={pick[k]}
          onChange={(e) => setPick((p) => ({ ...p, [k]: e.target.checked }))}
        />{' '}
        {`${label} · ${names.length}`}
      </label>
      {!!names.length && (
        <div className="dim small">{names.slice(0, 8).join(', ') + (names.length > 8 ? ', …' : '')}</div>
      )}
    </li>
  )
  return (
    <Dialog
      className="kit-new"
      onClose={close}
    >
      <h3>{t('kits.newTitle')}</h3>
      <div className="field">
        <label>{t('kits.newName')}</label>
        <input
          className="mono"
          value={name}
          placeholder="vk-base"
          aria-label={t('kits.newName')}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {!!name.trim() && (
        <p className="dim small mono">{slug ? t('kits.newFile', { file: `${slug}.ddkit` }) : t('kits.newNoFile')}</p>
      )}
      <div className="field">
        <label>{t('kits.newHost')}</label>
        <Seg
          name="kit-new-host"
          value={host}
          onChange={setHost}
          options={hosts.map((h) => ({ value: h, label: h }))}
        />
      </div>
      <div className="field">
        <label>{t('kits.newAgent')}</label>
        <Seg
          name="kit-new-agent"
          value={agent}
          onChange={setAgent}
          options={KIT_AGENTS.map((a) => ({ value: a, label: a }))}
        />
      </div>
      {what && <p className="dim small mono">{what.dir}</p>}
      <ul className="kit-tree">
        {row('skills', t('kits.newSkills'), what?.skills)}
        {row('agents', t('kits.newAgents'), what?.agents)}
        {row('commands', t('kits.newCommands'), what?.commands)}
        {row('mcp', t('kits.newMcp'), what?.mcp)}
      </ul>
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
                checked={kitAgents.includes(a)}
                onChange={(e) => setKitAgents((x) => (e.target.checked ? [...x, a] : x.filter((y) => y !== a)))}
              />{' '}
              {a}
            </label>
          ))}
        </span>
      </div>
      <p className="dim small">{t('kits.newHint')}</p>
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
          disabled={!slug || !host || !kitAgents.length}
          onClick={() => void go()}
        >
          {t('kits.newGo')}
        </button>
      </div>
    </Dialog>
  )
}

// A kit's .ddkit as a file download (kit.get export: refused when something in it looks like a key).
export async function exportKit(client: Call, src: string, k: LibraryKit) {
  const b = await client.call(src, 'kit.get', { name: k.name, export: true })
  const parts = await download((...x) => client.call(...x), src, b.token)
  const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${k.name}.ddkit`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
