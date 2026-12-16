/** @jsxImportSource react */
// Settings › Hub: which host is the dock's hub (client/hub.ts, set up over serve's ssh), its members as it reaches
// them (host.info hub), and what goes through it: links to the trackers and to the hub's MCP page.
import { useEffect, useState } from 'react'

import { fmtTime } from '../client/look.ts'
import { hubMove, silentAsk, useHostLoad, useViewReads } from '../client/scope.ts'
import { dockHub, state } from '../client/store.ts'
import { downText } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { silentSource } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err, Mark, Row, Sec, useLoad, useSave } from './settings-kit.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

export function HubPage({
  api,
  call,
  toTrackers,
  toMcp,
}: {
  api: WsClient['hub']
  call: WsClient['call']
  toTrackers: () => void
  toMcp?: (host: string) => void // none: the "mcp" lab is off
}) {
  const hub = dockHub() ?? null
  const [pick, setPick] = useState<string | null>(hub)
  const [changing, setChanging] = useState(false) // the hub's Change…: the host picker shown
  useEffect(() => (setPick(hub), setChanging(false)), [hub])
  const s = useSave()
  const [check, checkErr] = useLoad(() => (pick && pick !== hub ? api.check(pick) : Promise.resolve(null)), [pick, hub])
  // the members' connections, read while the page is open; a failed read keeps the last beside its error
  const hubE = useHostLoad(hub ?? '', 'hub', !!hub)
  const info = (hub && hubE?.hub) || null,
    infoErr = hub && hubE && !hubE.up ? downText(hub) : (hubE?.hubErr ?? '')
  // the hub's settings as the hosts domain last read them, read again as the hub changes
  const hr = useViewReads(call, 'settings', hub ? [hub] : [], true),
    hubSettings = hub ? hr.known[hub] : undefined
  useEffect(() => void (hub && hr.read(hub).catch(() => {})), [hub])
  const servers = Object.keys(hubSettings?.host.mcp ?? {}).join(', ')
  // Unanswered (the hub down): its members by name, as the client last heard them.
  const members =
    info?.hub
    ?? (state.hosts.find((h) => h.name === hub)?.hub ?? []).map((name) => ({
      name,
      connected: false,
      error: undefined as string | undefined,
    }))
  const [silent, setSilent] = useState<{ from: string; to: string | null } | null>(null) // asked before the move
  const go = (to: string | null, own = false) =>
    void s.go(() =>
      hubMove(to, () => api.set(to, own)).catch((e) => {
        const from = silentSource(e)
        if (from) setSilent({ from, to })
        throw e
      }),
    )
  const choices = [null, ...state.hosts.map((h) => h.name)]
  const on = members.filter((m) => m.connected).length
  const set = !!hub && pick === hub && !changing // the hub as it is: its name, Change… and Stop hub
  return (
    <>
      <p className="muted">{t('hub.intro')}</p>
      {!!hub && <p className="muted">{t('hub.kits')}</p>}
      <Row
        id="hub-host"
        title={t('hub.host')}
        desc={
          pick === null
            ? t('hub.noneHint')
            : pick === 'local' && !set
              ? t('hub.localHint')
              : pick === hub
                ? info?.hubSince
                  ? t('hub.since', { n: on, of: members.length, at: fmtTime(info.hubSince) })
                  : t('hub.connectedOf', { n: on, of: members.length })
                : ''
        }
        mark={<Mark s={s} />}
      >
        {set ? (
          <>
            <span className="mono">{hub}</span>
            <button
              className="btn"
              onClick={() => setChanging(true)}
            >
              {t('hub.change')}
            </button>
            <button
              className="btn danger"
              onClick={() => setPick(null)}
            >
              {t('hub.stopHub')}
            </button>
          </>
        ) : (
          <Seg
            name="hub"
            value={pick ?? ''}
            onChange={(v) => (setPick(v || null), v === hub && setChanging(false))} // the hub again: its row back
            options={choices.map((n) => ({ value: n ?? '', label: n ?? t('hub.none') }))}
          />
        )}
      </Row>
      <Err e={s.err} />
      {silent && (
        <ConfirmDialog
          text={silentAsk(silent.from, silent.to)}
          label={t('hub.ownGo')}
          close={() => setSilent(null)}
          act={() => go(silent.to, true)}
        />
      )}
      {pick === null && hub && (
        <div>
          <button
            className="btn"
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
          {!check && !checkErr && <p className="muted">{t('hub.checking')}</p>}
          {!!check?.members.length && (
            <List
              label={t('hub.members')}
              cols="minmax(120px, 1fr) minmax(160px, 2fr)"
            >
              {check.members.map((m) => (
                <ListRow
                  key={m.name}
                  id={m.name}
                  name={m.name}
                  cells={[
                    m.name,
                    <ListStatus
                      key="st"
                      role={m.ok ? 'ok' : 'warn'}
                      word={m.ok ? t('hub.ready') : (m.why ?? '')}
                    />,
                  ]}
                />
              ))}
            </List>
          )}
          {check && !check.members.length && <p className="muted">{t('hub.noMembers')}</p>}
          <p className="muted">{t('hub.key')}</p>
          <div>
            <button
              className="btn solid"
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
        >
          <Err e={infoErr} />
          {!!members.length && (
            <List
              label={t('hub.members')}
              cols="minmax(120px, 1fr) minmax(160px, 2fr)"
              act="96px"
            >
              {members.map((m) => (
                <ListRow
                  key={m.name}
                  id={m.name}
                  name={m.name}
                  cells={[
                    m.name,
                    <ListStatus
                      key="st"
                      role={m.connected ? 'ok' : m.error ? 'err' : 'warn'}
                      word={m.connected ? t('hub.connected') : (m.error ?? t('hub.connecting'))}
                      hollow={!m.connected && !m.error}
                      pulse={!m.connected && !m.error}
                    />,
                  ]}
                  action={
                    m.error ? (
                      <button
                        className="btn sm"
                        disabled={s.busy}
                        onClick={() => go(hub)}
                      >
                        {t('hub.again')}
                      </button>
                    ) : undefined
                  }
                />
              ))}
            </List>
          )}
          <p className="muted">{t('hub.fallback')}</p>
        </Sec>
      )}
      {hub && pick === hub && (
        <Sec
          id="hub-through"
          title={t('hub.through')}
        >
          <div className="line-row">
            <b>{t('hub.trackers')}</b>
            <span className="muted grow">{t('hub.trackersNote', { host: hub })}</span>
            <button
              className="link"
              onClick={toTrackers}
            >
              {t('hub.trackersLink')}
            </button>
          </div>
          {toMcp && (
            <div className="line-row">
              <b>{t('settings.page.mcp')}</b>
              <span className="muted grow">
                {servers && `${servers} · `}
                {t('hub.mcpNote', { host: hub })}
              </span>
              <button
                className="link"
                onClick={() => toMcp(hub)}
              >
                {t('hub.mcpLink', { host: hub })}
              </button>
            </div>
          )}
        </Sec>
      )}
    </>
  )
}
