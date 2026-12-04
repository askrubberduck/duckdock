/** @jsxImportSource react */
// New workspace's dialog: a new branch, an existing one, an open PR or a ticket.
import { useState } from 'react'

import { notifyError } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Project, Workspace, WorkspaceMode } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import { Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'
import { pickParams, SourceList, SourceSeg, useSources } from './ws-source.tsx'

// New workspace: a new branch (name, branch), an existing branch (local or origin's, fetched first), an open
// PR or a ticket, picked from a filtered list. A branch, PR or ticket some workspace already has opens that one instead.
// A ticket's workspace opens with the ticket as its new chat's draft (filled); breakdown: a draft to break it into
// tickets instead, in the ticket's workspace if one has it.
export type WsParams = { mode: WorkspaceMode; name?: string; branch?: string; pr?: number; label?: string }
export function NewWorkspace({
  client,
  host,
  p,
  ticket,
  close,
  create,
  jump,
  filled,
}: {
  client: WsClient
  host: string
  p: Project
  ticket?: Ticket
  close: () => void
  create: (v: WsParams) => Promise<Workspace>
  jump: (w: Workspace) => void
  filled: (w: Workspace, x: Ticket, breakdown: boolean) => void
}) {
  const [mode, setMode] = useState<WorkspaceMode>(p.git ? 'worktree' : 'folder')
  const [busy, setBusy] = useState(false)
  const [breakdown, setBreakdown] = useState(false)
  const s = useSources(client, host, p, ticket),
    { src, wss } = s
  const go = (v: Omit<WsParams, 'mode'>, x?: Ticket) => {
    if (busy) return
    setBusy(true)
    create({ mode, ...v }).then(
      (w) => (close(), x && filled(w, x, breakdown)),
      (e) => (notifyError(e), setBusy(false)),
    )
  }
  const hasFolder = wss.some((w) => w.mode === 'folder')
  const open = (w: Workspace) => (close(), jump(w))
  const tree = mode === 'worktree'
  return (
    <Dialog
      className={`form-modal${tree && src !== 'new' ? ' picker' : ''}`}
      aria-busy={busy}
    >
      <h3>{t('modal.newWs', { name: p.name })}</h3>
      <div className="frow">
        {t('common.mode')}
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            {
              value: 'worktree',
              label: t('modal.worktree'),
              disabled: !p.git,
              title: p.git ? undefined : t('modal.notGit'),
            },
            {
              value: 'folder',
              label: t('modal.folderMode'),
              disabled: hasFolder,
              title: hasFolder ? t('modal.exists') : undefined,
            },
          ]}
        />
      </div>
      {tree && (
        <div className="frow">
          {t('modal.source')}
          <SourceSeg s={s} />
        </div>
      )}
      {tree && src !== 'new' ? (
        <>
          <SourceList
            s={s}
            pick={(x) =>
              x.w
                ? (open(x.w), x.k === 'ticket' && breakdown && filled(x.w, x.x, true))
                : go(pickParams(x), x.k === 'ticket' ? x.x : undefined)
            }
          />
          {src === 'ticket' && (
            <label className="check">
              <input
                type="checkbox"
                checked={breakdown}
                onChange={(e) => setBreakdown(e.target.checked)}
              />{' '}
              {t('modal.breakdown')}
            </label>
          )}
          <div className="dim small">{t(src === 'ticket' ? 'modal.ticketKeys' : 'modal.srcKeys')}</div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]))
            go({ ...(v.name && { name: v.name }), ...(tree && v.branch && { branch: v.branch }) })
          }}
        >
          <label>
            {t('common.name')}{' '}
            <input
              name="name"
              autoFocus
              placeholder={mode === 'folder' ? p.name : t('common.optional')}
            />
          </label>
          {tree && (
            <label>
              {t('common.branch')}{' '}
              <input
                name="branch"
                className="mono"
                placeholder="duckdock/<name>"
              />
            </label>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={close}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={busy}
            >
              {busy ? '…' : t('modal.create')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
