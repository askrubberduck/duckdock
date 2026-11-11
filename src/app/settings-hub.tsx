/** @jsxImportSource react */
// Settings › Hub: which host is the dock's hub (client/hub.ts, set up over serve's ssh), its members as it reaches
// them (host.info hub), and what goes through it.
import { useEffect, useState } from 'react'

import { dockHub, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { HostInfo } from '../protocol.ts'
import { Err, Mark, Sec, useLoad, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'

const POLL_MS = 5000 // the members' connections, while the page is open

export function HubPage({ api, call }: { api: WsClient['hub']; call: WsClient['call'] }) {
  const hub = dockHub() ?? null
  const [pick, setPick] = useState<string | null>(hub)
  useEffect(() => setPick(hub), [hub])
  const s = useSave()
  const [check, checkErr] = useLoad(() => (pick && pick !== hub ? api.check(pick) : Promise.resolve(null)), [pick, hub])
  const [info, infoErr, reloadInfo] = useLoad(
    () => (hub ? call(hub, 'host.info', {}) : Promise.resolve(null as HostInfo | null)),
    [hub],
  )
  useEffect(() => {
    if (!hub) return
    const id = setInterval(() => void reloadInfo(), POLL_MS)
    return () => clearInterval(id)
  }, [hub])
  // Unanswered (the hub down): its members by name, as the client last heard them.
  const members =
    info?.hub
    ?? (state.hosts.find((h) => h.name === hub)?.hub ?? []).map((name) => ({
      name,
      connected: false,
      error: undefined as string | undefined,
    }))
  const go = (to: string | null) => void s.go(() => api.set(to))
  const choices = [null, ...state.hosts.map((h) => h.name)]
  return (
    <>
      <p className="dim">{t('hub.intro')}</p>
      <Sec
        id="hub-host"
        title={t('hub.host')}
        note={
          pick === null
            ? t('hub.noneHint')
            : pick === 'local'
              ? t('hub.localHint')
              : pick === hub
                ? t('hub.current')
                : ''
        }
        className="row"
        head={<Mark s={s} />}
      >
        <Seg
          name="hub"
          value={pick ?? ''}
          onChange={(v) => setPick(v || null)}
          options={choices.map((n) => ({ value: n ?? '', label: n ?? t('hub.none') }))}
        />
      </Sec>
      <Err e={s.err} />
      {pick === null && hub && (
        <div>
          <button
            disabled={s.busy}
            onClick={() => go(null)}
          >
            {t('hub.stop', { host: hub })}
          </button>
        </div>
      )}
      {pick && pick !== hub && (
        <Sec
          id="hub-check"
          title={t('hub.members')}
          note={t('hub.membersOf', { host: pick })}
        >
          <Err e={checkErr} />
          {!check && !checkErr && <p className="dim small">{t('hub.checking')}</p>}
          {check?.members.map((m) => (
            <div
              key={m.name}
              className="secret-row"
            >
              <span className={`dot ${m.ok ? 'ok' : 'warn'}`} />
              <span className="mono">{m.name}</span>
              <span className={m.ok ? 'dim small' : 'small'}>{m.ok ? t('hub.ready') : m.why}</span>
            </div>
          ))}
          {check && !check.members.length && <p className="dim small">{t('hub.noMembers')}</p>}
          <p className="dim small">{t('hub.key')}</p>
          <div>
            <button
              className="primary"
              disabled={s.busy || !check}
              onClick={() => go(pick)}
            >
              {t('hub.make', { host: pick })}
            </button>
          </div>
        </Sec>
      )}
      {hub && pick === hub && (
        <Sec
          id="hub-members"
          title={t('hub.members')}
          note={t('hub.connectedOf', {
            n: members.filter((m) => m.connected).length,
            of: members.length,
          })}
        >
          <Err e={infoErr} />
          {members.map((m) => (
            <div
              key={m.name}
              className="secret-row"
            >
              <span className={`dot ${m.connected ? 'ok' : m.error ? 'err' : 'hollow'}`} />
              <span className="mono">{m.name}</span>
              <span className={m.error ? 'err small mono grow' : 'dim small grow'}>
                {m.connected ? t('hub.connected') : (m.error ?? t('hub.connecting'))}
              </span>
              {m.error && (
                <button
                  disabled={s.busy}
                  onClick={() => go(hub)}
                >
                  {t('hub.again')}
                </button>
              )}
            </div>
          ))}
          <p className="dim small">{t('hub.fallback')}</p>
          <p className="dim small">{t('hub.through')}</p>
        </Sec>
      )}
    </>
  )
}
