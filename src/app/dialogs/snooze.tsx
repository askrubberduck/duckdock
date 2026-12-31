/** @jsxImportSource react */
// The time that a chat comes back at, typed: the snooze menu's last row.
import { useState } from 'react'

import type { Put } from '../../client/away.ts'
import { t } from '../../i18n/index.ts'
import { Duration, isoDay } from '../../lib/time.ts'
import { Dialog, DialogX } from '../ui/ui.tsx'

// A datetime-local input's value is local time without a zone.
const field = (ts: number) => `${isoDay(ts)}T${new Date(ts).toTimeString().slice(0, 5)}`

export function SnoozeDialog({ put, save, close }: { put: Put; save: (until: number) => void; close: () => void }) {
  const [v, setV] = useState(() => field(Date.now() + 1 * Duration.Hour))
  const at = new Date(v).getTime(), // NaN while a part of it is empty
    past = at <= Date.now(),
    go = () => at && !past && (save(at), close())
  return (
    <Dialog
      onClose={close}
      style={{ width: 'min(360px,92vw)' }}
    >
      <div className="dialog-head">
        <h2 className="title">{t('away.when')}</h2>
        <DialogX />
      </div>
      <div className="pad vstack gap-3">
        <span className="muted trunc">{put.name}</span>
        <input
          type="datetime-local"
          className="input mono"
          autoFocus
          aria-label={t('away.when')}
          min={field(Date.now())}
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && go()}
        />
        {past && <span className="err">{t('away.past')}</span>}
        <button
          type="button"
          className="btn accent"
          disabled={!at || past}
          onClick={go}
        >
          {t('away.set')}
        </button>
      </div>
    </Dialog>
  )
}
