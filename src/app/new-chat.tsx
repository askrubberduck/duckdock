/** @jsxImportSource react */
// New chat in a git project of the chats layout: where it runs (the project's folder, a workspace of it, a new one made
// from New workspace's sources), its agent and model, its first message. A project without git has no dialog: its chat
// starts in the folder at once (acts/workspace.ts newChatIn).
import { useState } from 'react'

import { liveWss } from '../client/new-ws.ts'
import { type ChatPlace, notifyError, startChat, state, wsLabel } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import type { Params, Project, Session, WorkspaceId } from '../protocol.ts'
import { kbd } from './keys.ts'
import type { OpenSettings } from './main.tsx'
import type { Client } from './modals.tsx'
import { fastOf, loadout, ModelMenu, type Slot, useAvailability } from './models.tsx'
import { isRemote } from './tauri.ts'
import { PickList, Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'
import { pickParams, SourceList, SourceSeg, useSources, type SourcePick, type Src } from './ws-source.tsx'

type Where = 'folder' | 'ws' | 'new'
// The dialog's choice as startChat's place; null: nothing picked yet. A source some workspace already has: that one.
export function chatPlace(
  where: Where,
  o: { ws?: WorkspaceId | null; src: Src; picked?: SourcePick | null; name?: string; branch?: string },
): ChatPlace | null {
  if (where === 'folder') return { k: 'folder' }
  if (where === 'ws') return o.ws ? { k: 'workspace', id: o.ws } : null
  if (o.src === 'new')
    return {
      k: 'create',
      params: { mode: 'worktree', ...(o.name && { name: o.name }), ...(o.branch && { branch: o.branch }) },
    }
  const x = o.picked?.k === o.src ? o.picked : null // a pick of the source still shown
  return !x
    ? null
    : x.w
      ? { k: 'workspace', id: x.w.id }
      : { k: 'create', params: { mode: 'worktree', ...pickParams(x) } }
}
// The places the dialog offers: a paired device makes no workspace (serve's remote.ts refuses workspace.create but a
// plan's hand-off), so only the folder workspace if it exists, and the existing ones; ws: any to pick.
export const wheres = (remote: boolean, folder: boolean, ws: boolean): Where[] =>
  remote ? [...(folder ? (['folder'] as const) : []), ...(ws ? (['ws'] as const) : [])] : ['folder', 'ws', 'new']
// A ticket's draft as the first message while the prompt is empty or still the last draft filled (last); once edited,
// the human's text stays.
export const nextDraft = (prompt: string, last: string, draft: string) =>
  !prompt.trim() || prompt === last ? draft : prompt
// The new chat's params: the composer's model pick, the first message if any.
export const chatParams = (
  host: string,
  p: Project,
  m: Slot,
  options: Record<string, string>,
  prompt: string,
): Omit<Params<'session.create'>, 'workspace' | 'rid'> => {
  const fast = fastOf(host, m, p.id)
  return {
    agent: m.agent,
    ...(m.model && { model: m.model }),
    ...(m.effort && { effort: m.effort }),
    ...(fast && { fast: true }),
    ...(Object.keys(options).length && { options }),
    ...(prompt.trim() && { prompt }),
  }
}

export function NewChat({
  client,
  host,
  p,
  close,
  done,
  settings,
}: {
  client: Client
  host: string
  p: Project
  close: () => void
  done: (s: Session) => void
  settings: OpenSettings
}) {
  const folder = liveWss(host, p).find((w) => w.mode === 'folder')
  const wss = liveWss(host, p).filter((w) => w.mode !== 'folder')
  const offered = wheres(isRemote, !!folder, wss.length > 0)
  const [where, setWhere] = useState<Where>(offered[0] ?? 'folder')
  const [ws, setWs] = useState<WorkspaceId | null>(null)
  const [picked, setPicked] = useState<SourcePick | null>(null)
  const [name, setName] = useState('')
  const [branch, setBranch] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Slot | null>(null)
  const [opts, setOpts] = useState<Record<string, string>>({})
  const [prompt, setPrompt] = useState('')
  const [draft, setDraft] = useState('') // the last ticket draft filled in
  const [busy, setBusy] = useState(false)
  const s = useSources(client, host, p)
  const why = useAvailability(client.call, host, true, p.id)
  const m: Slot = sel ?? loadout().find((x) => !why(x)) ?? { agent: 'claude', model: '' } // as the composer's
  const chats = (id: WorkspaceId) =>
    state.hosts.find((h) => h.name === host)?.sessions.filter((x) => x.workspace.id === id).length ?? 0
  const place = !offered.includes(where)
    ? null
    : chatPlace(where, { ws, src: s.src, picked, name: name.trim(), branch: branch.trim() })
  const go = () => {
    if (busy || !place) return
    setBusy(true)
    startChat(client.call, host, p.id, place, chatParams(host, p, m, opts, prompt)).then(
      (x) => (close(), done(x)),
      (e) => (notifyError(e), setBusy(false)),
    )
  }
  // a ticket picked: its draft as the first message (nextDraft; never sent by itself)
  const pick = (x: SourcePick) => {
    setPicked(x)
    if (x.k !== 'ticket') return
    const d = t('lane.startDraft', { key: x.x.key, title: x.x.title })
    setPrompt(nextDraft(prompt, draft, d))
    setDraft(d)
  }
  const shown = picked?.k === s.src ? picked : null
  const pickedName = shown && (shown.k === 'branch' ? shown.b : shown.k === 'pr' ? `#${shown.x.number}` : shown.x.key)
  return (
    <Dialog
      className="form-modal new-chat"
      aria-busy={busy}
      onClose={close}
    >
      <h3>{t('newChat.title', { name: p.name })}</h3>
      <div className="frow">
        {t('newChat.where')}
        <Seg
          name="where"
          value={where}
          onChange={setWhere}
          options={offered.map((v) => ({
            value: v,
            label: t(v === 'folder' ? 'newChat.folder' : v === 'ws' ? 'newChat.ws' : 'newChat.newWs'),
            disabled: v === 'ws' && !wss.length,
          }))}
        />
      </div>
      {!offered.length ? (
        <div className="dim small">{t('newChat.remoteNone')}</div>
      ) : where === 'folder' ? (
        <div className="dim small">
          {[folder?.dir ?? p.path, folder?.branch, t('newChat.folderNote')].filter(Boolean).join(' · ')}
        </div>
      ) : where === 'ws' ? (
        <PickList
          items={wss.map((w) => ({
            id: w.id,
            label: wsLabel(w),
            hint: [w.branch, tn('newChat.chats', chats(w.id))].filter(Boolean).join(' · '),
            badge: w.id === ws ? '✓' : undefined,
          }))}
          q={q}
          setQ={setQ}
          placeholder={t('newChat.filterWs')}
          empty={t('side.noWs')}
          onPick={(x) => setWs(wss.find((w) => w.id === x.id)!.id)}
        />
      ) : (
        <>
          <div className="frow">
            {t('modal.source')}
            <SourceSeg s={s} />
          </div>
          {s.src === 'new' ? (
            <>
              <label>
                {t('common.name')}{' '}
                <input
                  name="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('common.optional')}
                />
              </label>
              <label>
                {t('common.branch')}{' '}
                <input
                  name="branch"
                  className="mono"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="duckdock/<name>"
                />
              </label>
            </>
          ) : (
            <>
              <SourceList
                s={s}
                pick={pick}
              />
              {pickedName && (
                <div className="dim small">
                  {shown!.w
                    ? t('newChat.pickedIn', { name: pickedName, ws: wsLabel(shown!.w) })
                    : t('newChat.picked', { name: pickedName })}
                </div>
              )}
            </>
          )}
        </>
      )}
      {!isRemote && (
        <div className="frow">
          {t('common.agent')}
          <ModelMenu
            call={client.call}
            host={host}
            project={p.id}
            value={m}
            set={(x) => (setSel(x), setOpts({}))}
            editLoadout={() => settings('models')}
            options={opts}
            setOption={(id, v) => {
              const { [id]: _, ...rest } = opts
              setOpts(v === null ? rest : { ...rest, [id]: v })
            }}
            openAgent={(a) => settings('agents', { host, agent: a })}
          />
        </div>
      )}
      <textarea
        rows={4}
        autoFocus
        aria-label={t('newChat.prompt')}
        placeholder={t('newChat.prompt')}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
      />
      <div className="actions">
        <span className="dim small grow">{t('newChat.keys', { key: kbd('↵')! })}</span>
        <button
          type="button"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !place}
          onClick={go}
        >
          {busy ? '…' : t('newChat.start')}
        </button>
      </div>
    </Dialog>
  )
}
