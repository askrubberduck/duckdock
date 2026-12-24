/** @jsxImportSource react */
// Settings › a host's Overview: its sandboxes (HostSettings.sandbox), whether their engine can run, gVisor's install.
import { installKey, installOf } from '../client/installs.ts'
import { engineLook } from '../client/sandbox.ts'
import { useHostLoad } from '../client/scope.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import { type HostSettings, sandboxLimits } from '../protocol.ts'
import { useHostSettings } from './settings-host.tsx'
import { AutoField, Err, Mark, Row, Sec, UnitField, useSave } from './settings-kit.tsx'
import { Loading, Switch } from './ui/ui.tsx'

export function SandboxSec({
  client,
  h,
  install,
}: {
  client: Pick<Client, 'call'>
  h: HostState
  install: (t: Installable) => void
}) {
  const { v, hs, setHost } = useHostSettings(client, h)
  const c = hs?.sandbox,
    l = sandboxLimits(c)
  const e = useHostLoad(h.name, 'sandboxes', h.connected && !!c?.on)
  const s = useSave()
  if (!v) return null
  const put = (p: { [K in keyof NonNullable<HostSettings['sandbox']>]?: unknown }) =>
    s.go(() => setHost({ sandbox: p }))
  // An empty field is the default again.
  const num = (k: 'memory' | 'cpus' | 'max', unit: string) => (
    <UnitField
      unit={unit}
      label={t(`sandbox.${k}`)}
      value={String(l[k])}
      min={1}
      save={(x) => put({ [k]: x ? Number(x) : null })}
    />
  )
  const look = e?.sandboxes && engineLook(e.sandboxes, c)
  return (
    <Sec
      id="sandbox"
      title={t('sandbox.title')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <fieldset
        className="host-page"
        disabled={!h.connected}
      >
        <Row
          id="sandbox-on"
          title={t('sandbox.on')}
          desc={t('sandbox.hint')}
        >
          <Switch
            name="sandbox"
            aria-label={t('sandbox.on')}
            checked={!!c?.on}
            onChange={(x) => void put({ on: x.target.checked || null })}
          />
        </Row>
        <Err e={s.err || (c?.on && h.connected ? (e?.sandboxesErr ?? '') : '')} />
        {c?.on && (
          <>
            <Loading on={h.connected && !e?.sandboxes && !e?.sandboxesErr} />
            {look && (
              <div className="hrow gap-2">
                <span className="grow">
                  <span className={look.role}>{look.text}</span>
                  {look.hint && (
                    <>
                      <br />
                      <small className="muted">{look.hint}</small>
                    </>
                  )}
                </span>
                {look.install && (
                  <GvisorButton
                    host={h.name}
                    install={install}
                  />
                )}
              </div>
            )}
            <Row
              id="sandbox-engine"
              title={t('sandbox.engine')}
              desc={t('sandbox.engineHint')}
            >
              <AutoField
                label=""
                aria-label={t('sandbox.engine')}
                className="mono"
                placeholder={t('sandbox.engineHere')}
                value={c.engine ?? ''}
                save={(x) => put({ engine: x || null })}
              />
            </Row>
            <Row
              id="sandbox-network"
              title={t('sandbox.network')}
              desc={t('sandbox.networkHint')}
            >
              <Switch
                name="sandboxNetwork"
                aria-label={t('sandbox.network')}
                checked={l.network}
                onChange={(x) => void put({ network: x.target.checked ? null : false })}
              />
            </Row>
            <Row
              id="sandbox-memory"
              title={t('sandbox.memory')}
              desc={t('sandbox.limitHint')}
            >
              {num('memory', t('sandbox.gb'))}
            </Row>
            <Row
              id="sandbox-cpus"
              title={t('sandbox.cpus')}
              desc={t('sandbox.limitHint')}
            >
              {num('cpus', t('sandbox.cores'))}
            </Row>
            <Row
              id="sandbox-max"
              title={t('sandbox.max')}
              desc={t('sandbox.maxHint')}
            >
              {num('max', t('sandbox.pcs'))}
            </Row>
          </>
        )}
      </fieldset>
    </Sec>
  )
}

// The install goes on hidden (client/installs.ts); one that stops at a password goes on in a terminal.
function GvisorButton({ host, install }: { host: string; install: (t: Installable) => void }) {
  const x = installOf(installKey(host, 'gvisor'))
  const [text, act] = !x
    ? [t('sandbox.install'), () => install('gvisor')]
    : x.code === undefined
      ? [x.queued ? t('install.queued') : x.terminal ? t('install.terminal') : t('install.installing'), x.show]
      : x.sudo
        ? [t('install.openTerm'), x.term]
        : [t('install.retry'), () => void x.retry()]
  return (
    <button
      type="button"
      className="btn solid"
      title={x?.error}
      onClick={act}
    >
      {text}
    </button>
  )
}
