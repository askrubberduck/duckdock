/** @jsxImportSource react */
// dock.json in Settings: the one source of the app and repository layers' forms (serve's dock.get, then its dock
// messages), its save, and what is said over those forms when it is missing, empty or unparseable.
import { useEffect, useState } from 'react'

import { dockNone, saveAsk, takeFrom, type Take } from '../../client/dock-take.ts'
import { notify } from '../../client/notices.ts'
import type { DockRead } from '../../client/prefs.ts'
import { useViewReads } from '../../client/scope.ts'
import { msg, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { DockSettings } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { isRemote } from '../tauri.ts'
import { ConfirmDialog } from '../ui/ui.tsx'
import { Err, Mark, useSave } from './kit.tsx'

// file: dock.json as last read (a failed read: its error, till serve sends it again on the next connect). takes: the
// connected hosts' copies to take back into a missing or empty one. save: a merge patch into it, asked first while takes
// are offered (it would replace every host's copy); dialog: that question. take: a copy into it, refused once it has
// settings. None on a paired device (no form of it there).
export function useDock(client: Pick<WsClient, 'getDock' | 'on' | 'call' | 'setDock'>) {
  const [file, setFile] = useState<DockRead>()
  useEffect(() => {
    if (isRemote) return
    void client.getDock().then(setFile, (e: unknown) => setFile({ error: msg(e) }))
    const off = client.on((u) => void (u.type === 'dock' && setFile(u)))
    return () => void off()
  }, [])
  const none = dockNone(file)
  const up = state.hosts.filter((x) => x.connected).map((x) => x.name)
  // each connected host's copy of the app layer as the hosts domain last read it, read while dock.json has none
  const { known, read } = useViewReads(client.call, 'settings', up, true)
  useEffect(() => void (none && up.forEach((host) => void read(host).catch(() => {}))), [none, up.join(' ')])
  const takes = takeFrom(file, none ? up.map((host) => ({ host, app: known[host]?.app })) : [])
  const send = (patch: unknown, ifEmpty?: boolean) =>
    client.setDock(patch, ifEmpty).then(({ failed }) => {
      for (const f of failed) notify(t('settings.dockFailed', f), 'error')
    })
  const [ask, setAsk] = useState<{ text: string; ok: () => void; no: () => void }>()
  const save = (patch: unknown) => {
    const q = saveAsk(!!file && 'missing' in file, takes)
    return q
      ? new Promise<void>((res, rej) => {
          let sure = false // ConfirmDialog closes before it acts
          setAsk({
            text: t(...q),
            ok: () => ((sure = true), send(patch).then(res, rej)),
            no: () => void queueMicrotask(() => sure || rej(new Error(t('settings.dockNotSaved')))),
          })
        })
      : send(patch)
  }
  const dialog = ask && (
    <ConfirmDialog
      text={ask.text}
      label={t('settings.dockSaveAnyway')}
      act={ask.ok}
      close={() => (setAsk(undefined), ask.no())}
    />
  )
  return { file, takes, save, take: (app: DockSettings) => send(app, true), dialog }
}

// Over a form of dock.json: missing or empty while connected hosts keep an app layer (a new machine, say), each distinct
// copy offered back into it; unparseable, the file's error (its forms are locked till it is fixed).
export function DockBanner({
  file,
  takes,
  take,
}: {
  file: DockRead
  takes: Take[]
  take: (app: DockSettings) => Promise<unknown>
}) {
  const s = useSave()
  if ('error' in file) return <div className="banner err">{t('settings.dockBad', { error: file.error })}</div>
  if (file.copy) return <div className="banner warn">{t('settings.dockCopy')}</div>
  return (
    !!takes.length && (
      <div className="banner warn">
        <span className="grow">
          {t(file.missing ? 'settings.dockNone' : 'settings.dockEmpty', {
            host: takes.flatMap((x) => x.hosts).join(', '),
          })}
          {takes.length > 1 && ` ${t('settings.dockDiffer')}`}
        </span>
        {takes.map((x) => (
          <button
            className="btn"
            key={x.hosts.join(' ')}
            disabled={s.busy}
            onClick={() => void s.go(() => take(x.app))}
          >
            {t('settings.dockTake', { host: x.hosts.join(', ') })}
          </button>
        ))}
        <Mark s={s} />
        <Err e={s.err} />
      </div>
    )
  )
}
