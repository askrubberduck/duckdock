/** @jsxImportSource react */
// Settings › Kits › Create with an agent: what kit the human wants, the project its chat starts in, the agent.
import { useEffect, useState } from 'react'

import { kitProjects, kitSourceName, startKitChat } from '../client/kit-chat.ts'
import { notifyError, selectedRow } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, Params, Project, ProjectId, Session } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { kbd } from './keys.ts'
import { fastOf, loadout, ModelMenu, type Slot, useAvailability } from './models.tsx'
import { Chip } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

// The kit chat's params: the model pick, the first message if any.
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

export function KitChat({
  call,
  src,
  close,
  done,
  addProject,
  toModels,
  toAgent,
}: {
  call: WsClient['call']
  src: string
  close: () => void
  done: (s: Session) => void
  addProject: () => void
  toModels: () => void
  toAgent: (a: AgentKind) => void
}) {
  const [text, setText] = useState('')
  const [pick, setPick] = useState<ProjectId | null>(null)
  const [sel, setSel] = useState<Slot | null>(null)
  const [opts, setOpts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const cur = selectedRow()
  const live = kitProjects(src, cur?.host.name === src ? cur.session.workspace.projectId : undefined)
  const projects = live ?? []
  const p = projects.find((x) => x.id === pick) ?? projects[0]
  const why = useAvailability(call, src, true, p?.id)
  const m: Slot = sel ?? loadout().find((x) => !why(x)) ?? { agent: 'claude', model: '' } // as New chat's
  const ready = !!live && !!p && !!text.trim() && !busy
  const go = () => {
    if (!ready) return
    setBusy(true)
    startKitChat(call, src, p.id, chatParams(src, p, m, opts, ''), text).then(
      (s) => (close(), done(s)),
      (e) => (notifyError(e), setBusy(false)),
    )
  }
  const leave = () => busy || close() // a start under way keeps the dialog, as the other forms do
  // On the window, before Settings' own Esc, which closes the whole screen: a control disabled while it had the focus
  // leaves it on the body. An open menu takes its Esc first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.pop, .menu')) return
      e.preventDefault()
      e.stopPropagation()
      leave()
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  })
  return (
    <Dialog
      className="form-modal new-chat"
      aria-busy={busy}
      onClose={leave}
    >
      <h3>{t('kits.agentTitle')}</h3>
      <textarea
        rows={5}
        autoFocus
        aria-label={t('kits.agentWhat')}
        placeholder={t('kits.agentWhat')}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {!live ? (
        <div className="banner warn">{t('kits.agentOff', { host: kitSourceName(src) })}</div>
      ) : p ? (
        <>
          <div className="frow">
            {t('kits.agentProject')}
            <Chip
              value={p.id}
              onChange={setPick}
              options={projects.map((x) => ({ value: x.id, label: x.name, hint: x.path }))}
            />
          </div>
          <div className="dim small">
            {[src === 'local' ? t('kits.agentHere') : src, p.path, t('newChat.folderNote')].join(' · ')}
          </div>
          <div className="frow">
            {t('common.agent')}
            <ModelMenu
              call={call}
              host={src}
              project={p.id}
              value={m}
              set={(x) => (setSel(x), setOpts({}))}
              editLoadout={toModels}
              options={opts}
              setOption={(id, v) => {
                const { [id]: _, ...rest } = opts
                setOpts(v === null ? rest : { ...rest, [id]: v })
              }}
              openAgent={toAgent}
            />
          </div>
          <div className="dim small">{t('kits.agentNote')}</div>
        </>
      ) : (
        <div className="banner warn">
          <span className="grow">{t('kits.agentNoProject', { host: kitSourceName(src) })}</span>
          <button
            type="button"
            onClick={addProject}
          >
            {t('cmd.addProject')}
          </button>
        </div>
      )}
      <div className="actions">
        <span className="dim small grow">{p && t('newChat.keys', { key: kbd('↵')! })}</span>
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
          disabled={!ready}
          onClick={go}
        >
          {busy ? '…' : t('newChat.start')}
        </button>
      </div>
    </Dialog>
  )
}
