/** @jsxImportSource react */
// Settings › Kits › Create with an agent: what kit the human wants, the project its chat starts in, the agent.
import { useState } from 'react'

import { kitProjects, kitSourceName, startKitChat } from '../../client/kits/chat.ts'
import { notify } from '../../client/notices.ts'
import { selectedRow } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Params, Project, ProjectId, Session } from '../../protocol.ts'
import { fastOf, ModelMenu, type Slot, useAvailability } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import { kbd } from '../keys.ts'
import { usePhone } from '../phone/phone.tsx'
import { loadout } from '../shared-prefs.ts'
import { Chip } from '../ui/menu.tsx'
import { Dialog } from '../ui/ui.tsx'

// The kit chat's params: the model pick, the first message if any.
export const chatParams = (
  host: string,
  p: Project,
  m: Slot,
  prompt: string,
): Omit<Params<'session.create'>, 'workspace' | 'rid'> => {
  const fast = fastOf(host, m, p.id)
  return {
    agent: m.agent,
    ...(m.model && { model: m.model }),
    ...(m.effort && { effort: m.effort }),
    ...(fast && { fast: true }),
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
}: {
  call: WsClient['call']
  src: string
  close: () => void
  done: (s: Session) => void
  addProject: () => void
  toModels: () => void
}) {
  const phone = usePhone()
  const [text, setText] = useState('')
  const [pick, setPick] = useState<ProjectId | null>(null)
  const [sel, setSel] = useState<Slot | null>(null)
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
    startKitChat(call, src, p.id, chatParams(src, p, m, ''), text).then(
      (s) => (close(), done(s)),
      (e) => (notify(e), setBusy(false)),
    )
  }
  return (
    <Dialog
      aria-busy={busy}
      dirty={!!text.trim()}
      onClose={close}
    >
      <div className="dialog-head">
        <b>{t('kits.agentTitle')}</b>
      </div>
      <textarea
        className="textarea"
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
          <div className="xs muted">
            {[src === 'local' ? t('kits.agentHere') : src, p.path, t('newChat.folderNote')].join(' · ')}
          </div>
          <div className="frow">
            {t('common.agent')}
            <ModelMenu
              call={call}
              host={src}
              project={p.id}
              value={m}
              set={setSel}
              editLoadout={toModels}
            />
          </div>
          <div className="xs muted">{t('kits.agentNote')}</div>
        </>
      ) : (
        <div className="banner warn">
          <span className="grow">{t('kits.agentNoProject', { host: kitSourceName(src) })}</span>
          <button
            className="btn sm"
            type="button"
            onClick={addProject}
          >
            {t('cmd.addProject')}
          </button>
        </div>
      )}
      <div className="dialog-foot">
        <span className="xs muted grow">{p && !phone && t('newChat.keys', { key: kbd('↵')! })}</span>
        <button
          className="btn sm"
          type="button"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn solid sm"
          disabled={!ready}
          onClick={go}
        >
          {busy ? '…' : t('newChat.start')}
        </button>
      </div>
    </Dialog>
  )
}
