/** @jsxImportSource react */
// What the foreman did with a task without the human (ForemanDid): what it rests on, and the way back.
import { useState } from 'react'

import { didText, undoDid } from '../../client/factory/foreman-did.ts'
import { msg } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { ForemanDid } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { OwnWords } from './foreman.tsx'

export function Did({
  client,
  host,
  d,
  changed,
}: {
  client: WsClient
  host: string
  d: ForemanDid
  changed: () => void
}) {
  const [open, setOpen] = useState(false), // the right answer's field
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    x = didText(d)
  const undo = async (text?: string) => {
    setBusy(true)
    setErr('')
    try {
      await undoDid(client.call, host, d, text)
      setOpen(false)
      changed()
    } catch (e) {
      setErr(msg(e))
      throw e
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="vstack gap-1"
      data-did={d.id}
    >
      <span>{x.what}</span>
      {x.quote && (
        <blockquote className="muted">
          {x.quote.by}: {x.quote.text}
        </blockquote>
      )}
      {err && (
        <p
          className="err"
          role="alert"
        >
          {err}
        </p>
      )}
      {open ? (
        <OwnWords
          k={`did/${d.project}/${d.id}`}
          label={t('foreman.did.right')}
          ask={undo}
          focus
        />
      ) : (
        (x.undo || x.note) && (
          <div className="hrow gap-2">
            {x.undo && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => (d.undo === 'answer' ? setOpen(true) : void undo().catch(() => {}))}
              >
                {x.undo}
              </button>
            )}
            {x.note && <span className="xs muted">{x.note}</span>}
          </div>
        )
      )}
    </div>
  )
}
