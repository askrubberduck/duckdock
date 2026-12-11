/** @jsxImportSource react */
// The kit editor's dialogs (kit-editor.tsx): a part's text, its parts added from a host (captured there, relayed:
// kit.edit's merge), from another kit of the library (take) or written here (put), and the pick of names they share.
import { useEffect, useState } from 'react'

import { KIT_AGENTS } from '../agents.ts'
import {
  captureHosts,
  kitPicks,
  NO_PICKS,
  PART_NAME,
  pathFor,
  type PartGroup,
  type Picks,
  picksPaths,
} from '../client/kit-edit.ts'
import { AGENT_NAME } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, KitShow, LibraryKit, Result } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err, useSave } from './settings-kit.tsx'
import { Seg, Select } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

type Call = Pick<WsClient, 'call'>
const GROUP_LABEL = {
  skills: 'kits.newSkills',
  agents: 'kits.newAgents',
  commands: 'kits.newCommands',
  mcp: 'kits.partMcp',
} as const satisfies Record<PartGroup, string>

// A check per name, under a check per group (all or none): a capture's (kit.capturable) or another kit's parts.
function PartPicker({ names, sel, set }: { names: Partial<Picks>; sel: Picks; set: (p: Picks) => void }) {
  const groups = (Object.keys(GROUP_LABEL) as PartGroup[]).filter((g) => names[g]?.length)
  if (!groups.length) return <p className="muted">{t('kits.nothingThere')}</p>
  return (
    <ul className="kit-tree">
      {groups.map((g) => {
        const all = names[g]!
        const on = sel[g]
        return (
          <li key={g}>
            <label className="check">
              <input
                className="cb"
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
                      className="cb"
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

// A part's text, edited here: Done keeps it in the draft.
export function TextDialog({
  path,
  value,
  close,
  done,
}: {
  path: string
  value: string
  close: () => void
  done: (v: string) => void
}) {
  const [v, setV] = useState(value)
  return (
    <Dialog
      className="kit-edit wide"
      onClose={close}
    >
      <div className="kit-editor">
        <div className="kit-topbar">
          <span className="kit-name">
            <b className="mono trunc">{path}</b>
            {v !== value && <span className="meta">{t('settings.unsaved')}</span>}
          </span>
          <span className="kit-acts">
            <button
              type="button"
              className="btn sm"
              onClick={close}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn solid sm"
              onClick={() => done(v)}
            >
              {t('kits.done')}
            </button>
          </span>
        </div>
        <textarea
          className="textarea kit-text"
          value={v}
          aria-label={path}
          spellCheck={false}
          onChange={(e) => setV(e.target.value)}
        />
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

export function FromHost({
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
          options={KIT_AGENTS.map((a) => ({ value: a, label: AGENT_NAME[a] }))}
        />
      </div>
      {what && <p className="muted mono">{what.dir}</p>}
      {what && (
        <PartPicker
          names={{ skills: what.skills, agents: what.agents, commands: what.commands, mcp: what.mcp }}
          sel={picks}
          set={setPicks}
        />
      )}
      <div className="actions">
        <button
          className="btn"
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn solid"
          disabled={!Object.values(picks).some((l) => l.length)}
          onClick={() => add({ host, agent, picks })}
        >
          {t('kits.add')}
        </button>
      </div>
    </Dialog>
  )
}

export function FromKit({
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
        <p className="muted">{t('kits.noOther')}</p>
      ) : (
        <>
          <div className="field">
            <label>{t('kits.pickKit')}</label>
            <Select
              value={name}
              label={t('kits.pickKit')}
              onChange={setName}
              options={kits.map((k) => ({ value: k.name, label: k.title ?? k.name }))}
            />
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
          className="btn"
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn solid"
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
export function WritePart({ close, add }: { close: () => void; add: (path: string, text: string) => void }) {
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
            className="input mono"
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
        className="textarea mono kit-text"
        value={text}
        placeholder={kind === 'skills' ? `---\nname: ${name || 'my-skill'}\ndescription: …\n---\n` : ''}
        aria-label={t('kits.addText')}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="actions">
        <button
          className="btn"
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn solid"
          disabled={!okName || !text.trim()}
          onClick={() => add(pathFor(kind, name), text)}
        >
          {t('kits.add')}
        </button>
      </div>
    </Dialog>
  )
}
