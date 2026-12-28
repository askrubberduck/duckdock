/** @jsxImportSource react */
// Settings › Containers, a host's row: what the containers of chats' commands may take here, whether Docker can
// run them, gVisor's install, the containers there are and the hosts whose chats run commands here.
import { bytes } from '../client/archive-rule.ts'
import {
  autoHint,
  BOX_LIMITS,
  boxKey,
  boxLook,
  boxName,
  endBox,
  engineDown,
  engineName,
  putAuto,
} from '../client/box.ts'
import { useHostLoad } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import type { BoxList } from '../protocol.ts'
import { InstallButton } from './install-button.tsx'
import { useHostSettings } from './settings-host.tsx'
import { Err, Mark, Row, Sec, UnitField, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Loading, Switch } from './ui/ui.tsx'

type Props = { client: Pick<Client, 'call'>; h: HostState; install: (t: Installable) => void }

function Engine({ e, host, install }: { e: BoxList['engine']; host: string; install: Props['install'] }) {
  return (
    <div className="hrow gap-2">
      <span className="grow">
        {e.state === 'ready' ? (
          <span className="ok">{engineName(e)}</span>
        ) : (
          <>
            <span className={e.state === 'gvisor' ? 'warn' : 'err'}>
              {e.state === 'gvisor' ? t('box.gvisor') : engineDown(e, host).why}
            </span>
            <br />
            <small className="muted">{e.state === 'gvisor' ? t('box.gvisorHint') : engineDown(e, host).hint}</small>
          </>
        )}
      </span>
      {e.state === 'gvisor' && (
        <InstallButton
          host={host}
          tool="gvisor"
          label={t('box.install')}
          install={install}
        />
      )}
    </div>
  )
}

export function BoxesPage({ client, h, install }: Props) {
  const { v, hs, setHost } = useHostSettings(client, h)
  const e = useHostLoad(h.name, 'boxes', h.connected)
  const s = useSave(),
    ends = useSave()
  if (!v) return null
  const l = e?.boxes
  const put = (p: object) => s.go(() => setHost({ box: p }))
  return (
    <>
      <Sec
        id="boxes"
        title={t('box.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <p className="muted">{t('box.note')}</p>
        <fieldset
          className="host-page"
          disabled={!h.connected}
        >
          <Err e={s.err || (h.connected ? (e?.boxesErr ?? '') : '')} />
          <Loading on={h.connected && !l && !e?.boxesErr} />
          {l && (
            <>
              <Engine
                e={l.engine}
                host={h.name}
                install={install}
              />
              {l.engine.apple !== undefined && (
                <Row
                  id="box-apple"
                  title={t('box.f.apple')}
                  desc={t('box.f.appleHint')}
                >
                  {l.engine.apple ? (
                    <Switch
                      name="boxApple"
                      aria-label={t('box.f.apple')}
                      checked={hs?.box?.apple ?? true}
                      onChange={(x) => void put({ apple: x.target.checked ? null : false })}
                    />
                  ) : (
                    <InstallButton
                      host={h.name}
                      tool="apple-container"
                      label={t('box.appleInstall')}
                      install={install}
                    />
                  )}
                </Row>
              )}
              {l.auto && !isRemote && (
                <Row
                  id="box-auto"
                  title={t('box.f.auto')}
                  desc={autoHint(hs?.box?.auto)}
                >
                  <Switch
                    name="boxAuto"
                    aria-label={t('box.f.auto')}
                    checked={!!hs?.box?.auto}
                    disabled={s.busy}
                    onChange={(x) => {
                      const on = x.target.checked
                      void s.go(() => putAuto(client.call, h.name, state.hosts, on, (box) => setHost({ box })))
                    }}
                  />
                </Row>
              )}
              {BOX_LIMITS.map(([k, unit]) => (
                <Row
                  key={k}
                  id={`box-${k}`}
                  title={t(`box.f.${k}`)}
                  desc={t(`box.f.${k}Hint`)}
                >
                  <UnitField
                    unit={t(unit)}
                    label={t(`box.f.${k}`)}
                    value={String(hs?.box?.[k] ?? l.limits[k])}
                    min={1}
                    // an empty field is the default again
                    save={(x) => put({ [k]: x ? Number(x) : null })}
                  />
                </Row>
              ))}
              <Row
                id="box-battery"
                title={t('box.f.battery')}
                desc={t('box.f.batteryHint')}
              >
                <Switch
                  name="boxBattery"
                  aria-label={t('box.f.battery')}
                  checked={!!hs?.box?.battery}
                  onChange={(x) => void put({ battery: x.target.checked || null })}
                />
              </Row>
              <Row
                id="box-network"
                title={t('box.f.network')}
                desc={t('box.f.networkHint')}
              >
                <Switch
                  name="boxNetwork"
                  aria-label={t('box.f.network')}
                  checked={hs?.box?.network ?? true}
                  onChange={(x) => void put({ network: x.target.checked ? null : false })}
                />
              </Row>
            </>
          )}
        </fieldset>
      </Sec>
      {l && !!(l.boxes.length || l.from.length) && (
        <Sec
          id="boxes-now"
          title={t('box.now')}
        >
          <Err e={ends.err} />
          {!!l.boxes.length && (
            <List
              label={t('box.now')}
              cols="minmax(120px, 1.4fr) minmax(150px, 1.2fr) minmax(150px, 1.2fr) 80px"
              act="110px"
              head={[t('box.col.ws'), t('box.col.from'), t('kits.col.state'), t('box.col.disk')]}
            >
              {l.boxes.map((b) => (
                <ListRow
                  key={boxKey(b)}
                  id={boxKey(b)}
                  name={boxName(b, h)}
                  cells={[
                    boxName(b, h),
                    [b.from || t('box.m.this'), b.sandbox && t('step.sandbox')].filter(Boolean).join(' · '),
                    <ListStatus
                      key="st"
                      {...boxLook(b)}
                      pulse={b.state === 'run'}
                    />,
                    bytes(b.disk),
                  ]}
                  action={
                    b.state !== 'build' && (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={ends.busy || !h.connected}
                        onClick={() => void ends.go(() => endBox(client.call, h.name, b))}
                      >
                        {t(b.state === 'run' ? 'box.stopShort' : 'common.remove')}
                      </button>
                    )
                  }
                />
              ))}
            </List>
          )}
          {!isRemote
            && l.from.map((x) => (
              <Row
                key={x.machine}
                id={`box-from-${x.machine}`}
                title={t('box.from', { host: x.name })}
                desc={t('box.fromHint')}
              >
                <button
                  type="button"
                  className="btn sm"
                  disabled={ends.busy || !h.connected}
                  onClick={() => void ends.go(() => client.call(h.name, 'box.revoke', { machine: x.machine }))}
                >
                  {t('box.revoke')}
                </button>
              </Row>
            ))}
        </Sec>
      )}
    </>
  )
}
