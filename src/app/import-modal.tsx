/** @jsxImportSource react */
// Import a session: an agent's session id, by host, agent and permission.
import { useState } from 'react'

import { AGENT_NAME } from '../client/look.ts'
import { notifyError } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type PermissionMode, type Session } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import type { Overlay } from './overlay.ts'
import { useHostSettingsValue, hasReviewer, defaultPerm, PermChip } from './perm-plan.tsx'
import { Chip } from './ui/menu.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

// Modal form; FormData values arrive trimmed. On success shows the overlay submit returns (or none);
// on failure toasts and stays open.
function FormModal({
  title,
  label,
  submit,
  close,
  children,
}: {
  title: string
  label: string
  submit: (v: Record<string, string>) => Promise<Overlay | void>
  close: (next?: Overlay | null) => void
  children: React.ReactNode
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog aria-busy={busy}>
      <form
        className="vstack gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]))
          submit(v).then(
            (next) => close(next ?? null),
            (err) => (notifyError(err), setBusy(false)),
          )
        }}
      >
        <div className="dialog-head">
          <h2 className="title">{title}</h2>
          <IconButton
            icon="x"
            label={t('settings.close')}
            disabled={busy}
            onClick={() => close()}
          />
        </div>
        {children}
        <div className="dialog-foot">
          <button
            className="btn sm"
            type="button"
            disabled={busy}
            onClick={() => close()}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="btn solid sm"
            disabled={busy}
          >
            {busy ? '…' : label}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

const AGENT_CHOICES = AGENTS.map((a) => ({ value: a, label: AGENT_NAME[a] }))

export function ImportModal({
  call,
  hosts,
  host: init,
  close,
  done,
}: {
  call: WsClient['call']
  hosts: string[]
  host: string
  close: () => void
  done: (host: string, s: Session) => void
}) {
  const [host, setHost] = useState(init)
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const hs = useHostSettingsValue(call, host, null),
    def = defaultPerm(hs && hs.host, agent, false)
  return (
    <FormModal
      title={t('modal.import')}
      label={t('modal.importBtn')}
      close={close}
      submit={async (v) => {
        done(
          host,
          await call(host, 'session.import', { agent, ...(perm && { permission: perm }), agentSessionId: v.id! }),
        )
      }}
    >
      <div className="setting-row compact">
        <span className="xs muted">{t('common.host')}</span>
        <div className="setting-ctl">
          <Chip
            value={host}
            onChange={setHost}
            options={hosts.map((h) => ({ value: h, label: h }))}
          />
        </div>
      </div>
      <div className="setting-row compact">
        <span className="xs muted">{t('common.agent')}</span>
        <div className="setting-ctl">
          <Chip
            value={agent}
            onChange={setAgent}
            options={AGENT_CHOICES}
          />
        </div>
      </div>
      <label className="setting-row compact">
        <span className="xs muted">{t('common.sessionId')}</span>
        <input
          name="id"
          className="input mono"
          required
          autoFocus
          placeholder={t('modal.sessionIdPlaceholder')}
        />
      </label>
      <div className="setting-row compact">
        <span className="xs muted">{t('common.permission')}</span>
        <div className="setting-ctl">
          <PermChip
            value={perm}
            set={setPerm}
            def={def}
            reviewer={hasReviewer(hs)}
          />
        </div>
      </div>
    </FormModal>
  )
}
