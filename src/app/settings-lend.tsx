/** @jsxImportSource react */
// What a host gives the others: who sends commands here, the limits and the environments, in its Overview. Behind the
// Labs switch until it is on. The other side is settings-borrow.tsx.
import { bytes } from '../client/archive-rule.ts'
import { lendLook, letIn } from '../client/borrow.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type LendRow, type LendSettings, lendLimits, letsIn } from '../protocol.ts'
import { lab } from './models.tsx'
import { usePeers } from './settings-borrow.tsx'
import { useHostSettings } from './settings-host.tsx'
import { Err, Mark, Row, Sec, UnitField, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Loading, Switch } from './ui/ui.tsx'

type LendProps = { client: Pick<Client, 'call'>; h: HostState }
export function LendSec(p: LendProps) {
  const { hs } = useHostSettings(p.client, p.h)
  return !isRemote && (lab('borrow') || hs?.lend?.on) ? <LendRows {...p} /> : null
}
function LendRows({ client, h }: LendProps) {
  const { v, hs, setHost } = useHostSettings(client, h)
  const c = hs?.lend,
    l = lendLimits(c)
  const [all, err, reload] = usePeers(client.call, c?.on ? 1 : 0)
  const s = useSave()
  if (!v) return null
  const me = all?.find((x) => x.host === h.name)
  const go = (f: () => Promise<unknown>) => void s.go(() => f().then(reload))
  const put = (p: { [K in keyof LendSettings]?: unknown }) => s.go(() => setHost({ lend: p }).then(reload))
  const num = (k: 'memory' | 'cpus' | 'max' | 'keepDays', unit: string) => (
    <UnitField
      unit={unit}
      label={t(`lend.${k}`)}
      value={String(l[k])}
      min={1}
      save={(x) => put({ [k]: x ? Number(x) : null })}
    />
  )
  const act = (b: LendRow) => {
    const stop = b.state === 'run'
    return (
      <button
        type="button"
        className="btn sm"
        disabled={s.busy}
        onClick={() =>
          go(() => client.call(h.name, stop ? 'lend.stop' : 'lend.drop', { machine: b.machine, name: b.name }))
        }
      >
        {t(stop ? 'lend.stop' : 'common.remove')}
      </button>
    )
  }
  const others = (all ?? []).filter((x) => x !== me)
  const from = [
    ...others.map((x) => ({ name: x.name, machine: x.machine, on: letsIn(c, x.machine), x })),
    ...(c?.from ?? [])
      .filter((x) => !others.some((y) => y.machine === x.machine))
      .map(({ name, machine }) => ({ name, machine, on: true, x: undefined })),
  ]
  return (
    <>
      <Sec
        id="lend"
        title={t('lend.title')}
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
            id="lend-on"
            title={t('lend.on')}
            desc={t('lend.hint')}
          >
            <Switch
              name="lend"
              aria-label={t('lend.on')}
              checked={!!c?.on}
              onChange={(x) => void put({ on: x.target.checked || null })}
            />
          </Row>
          <Err e={s.err || err} />
          {c?.on && (
            <>
              <Loading on={h.connected && !all && !err} />
              {me?.engine
                && (me.engine.state === 'ready' ? (
                  <span className="ok">
                    {[t('sandbox.ready'), me.engine.version && `Docker ${me.engine.version}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : (
                  <span className="err">{t('sandbox.docker', { error: me.engine.error ?? '' })}</span>
                ))}
              {!!from.length && (
                <List
                  label={t('lend.sources')}
                  cols="minmax(120px, 1fr) minmax(160px, 2fr)"
                  act="110px"
                  head={[t('lend.host'), t('lend.access')]}
                >
                  {from.map((x) => (
                    <ListRow
                      key={x.machine}
                      id={x.machine}
                      name={x.name}
                      cells={[
                        x.name,
                        <ListStatus
                          key="st"
                          role={x.on ? 'ok' : 'muted'}
                          word={t(x.on ? 'lend.allowed' : 'lend.denied')}
                        />,
                      ]}
                      action={
                        <button
                          type="button"
                          className="btn sm"
                          disabled={s.busy || !me}
                          onClick={() =>
                            go(() =>
                              x.x
                                ? setHost(letIn(me!, x.x, !x.on))
                                : setHost({ lend: { from: c.from!.filter((y) => y.machine !== x.machine) } }),
                            )
                          }
                        >
                          {t(x.on ? 'lend.deny' : 'lend.allow')}
                        </button>
                      }
                    />
                  ))}
                </List>
              )}
              <Row
                id="lend-memory"
                title={t('lend.memory')}
                desc={t('lend.limitHint')}
              >
                {num('memory', t('sandbox.gb'))}
              </Row>
              <Row
                id="lend-cpus"
                title={t('lend.cpus')}
                desc={t('lend.limitHint')}
              >
                {num('cpus', t('sandbox.cores'))}
              </Row>
              <Row
                id="lend-max"
                title={t('lend.max')}
                desc={t('lend.maxHint')}
              >
                {num('max', t('sandbox.pcs'))}
              </Row>
              <Row
                id="lend-battery"
                title={t('lend.battery')}
                desc={t('lend.batteryHint')}
              >
                <Switch
                  name="lendBattery"
                  aria-label={t('lend.battery')}
                  checked={l.battery}
                  onChange={(x) => void put({ battery: x.target.checked || null })}
                />
              </Row>
              <Row
                id="lend-keep"
                title={t('lend.keepDays')}
                desc={t('lend.keepHint')}
              >
                {num('keepDays', t('lend.days'))}
              </Row>
            </>
          )}
        </fieldset>
      </Sec>
      {!!me?.boxes.length && (
        <Sec
          id="lend-boxes"
          title={t('lend.boxes')}
        >
          <List
            label={t('lend.boxes')}
            cols="minmax(120px, 1.2fr) minmax(90px, 1fr) minmax(175px, 1.6fr) 80px"
            act="110px"
            head={[t('lend.project'), t('lend.from'), t('lend.state'), t('lend.disk')]}
          >
            {me.boxes.map((b) => {
              const look = lendLook(b)
              return (
                <ListRow
                  key={`${b.machine}/${b.name}`}
                  id={`${b.machine}/${b.name}`}
                  name={b.project}
                  cells={[
                    b.project,
                    b.from,
                    <ListStatus
                      key="st"
                      {...look}
                      pulse={b.state === 'run'}
                    />,
                    bytes(b.disk),
                  ]}
                  action={act(b)}
                />
              )
            })}
          </List>
        </Sec>
      )}
    </>
  )
}
