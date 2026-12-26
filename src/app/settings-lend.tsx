/** @jsxImportSource react */
// Commands on another host: a project's choice of the host for them (BorrowSec, in the project's form), and what a host
// gives the others (LendSec, in its Overview). Behind the Labs switch until either is set.
import { bytes } from '../client/archive-rule.ts'
import { executorOf, lendLook, letIn, peersOf, reach } from '../client/borrow.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type LendRow, type LendSettings, lendLimits, letsIn, type ProjectSettings } from '../protocol.ts'
import { lab } from './models.tsx'
import { useHostSettings } from './settings-host.tsx'
import { Err, Mark, Row, Sec, UnitField, useLoad, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Select } from './ui/menu.tsx'
import { Loading, Switch } from './ui/ui.tsx'

// Every host that answers now, each with its machine's id.
const usePeers = (call: Client['call'], gen = 0) => {
  const up = state.hosts.flatMap((h) => (h.connected ? [h.name] : [])).join('\n')
  return useLoad(() => peersOf(call, up.split('\n')), [up, gen], [])
}

export type Borrow = NonNullable<ProjectSettings['borrow']>
// The draft's text fields, one entry a line.
export type BorrowDraft = { executor?: Borrow['executor']; commands: string; back: string; env: boolean }
export const draftOf = (b?: Borrow): BorrowDraft => ({
  executor: b?.executor,
  commands: (b?.commands ?? []).join('\n'),
  back: (b?.back ?? []).join('\n'),
  env: !!b?.env,
})
const lines = (s: string, tidy = (x: string) => x) => {
  const l = s
    .split('\n')
    .map((x) => tidy(x.trim()))
    .filter(Boolean)
  return l.length ? l : undefined
}
export const borrowOf = (d: BorrowDraft): Borrow | undefined =>
  d.executor && {
    executor: d.executor,
    commands: lines(d.commands),
    back: lines(d.back, (x) => x.replace(/\/+$/, '')),
    env: d.env || undefined,
  }

type BorrowProps = { call: Client['call']; host: string; d: BorrowDraft; set: (d: BorrowDraft) => void }
export const BorrowSec = (p: BorrowProps) =>
  !isRemote && (lab('borrow') || p.d.executor) ? <BorrowRows {...p} /> : null
function BorrowRows({ call, host, d, set }: BorrowProps) {
  const [all, err, reload] = usePeers(call)
  const s = useSave()
  const me = all?.find((x) => x.host === host),
    to = d.executor,
    there = all?.find((x) => x.machine === to?.machine)
  const open = !!to && !!me && !!there && letsIn(there.lend, me.machine)
  const [, unreached] = useLoad(async () => (open ? reach(call, host, to) : null), [open, to?.machine, to?.host])
  const put = (p: Partial<BorrowDraft>) => set({ ...d, ...p })
  const options = [
    { value: '', label: t('borrow.none') },
    ...(all ?? []).filter((x) => x !== me).map((x) => ({ value: x.machine as string, label: x.name })),
    ...(to && !there ? [{ value: to.machine as string, label: to.name }] : []),
  ]
  const pick = (m: string) => {
    if (m === (to?.machine ?? '')) return // it may not answer now
    const x = all?.find((y) => y.machine === m)
    put({ executor: x && executorOf(x) })
  }
  return (
    <Sec
      id="borrow"
      title={t('borrow.title')}
    >
      <Row
        id="borrow-host"
        title={t('borrow.host')}
        desc={t('borrow.hostHint', { host: me?.name ?? host })}
      >
        <Select
          label={t('borrow.host')}
          value={to?.machine ?? ''}
          options={options}
          disabled={!me}
          onChange={pick}
        />
      </Row>
      <Err e={err || s.err} />
      {to && me && there && !open && (
        <div className="hrow gap-2">
          <span className="grow">
            <span className="warn">{t('borrow.closed', { host: to.name, source: me.name })}</span>
            <br />
            <small className="muted">{t('borrow.closedHint', { host: to.name, source: me.name })}</small>
          </span>
          <button
            type="button"
            className="btn sm solid"
            disabled={s.busy}
            onClick={() =>
              void s.go(() => call(there.host, 'settings.setHost', { patch: letIn(there, me) }).then(reload))
            }
          >
            {t('lend.allow')}
          </button>
        </div>
      )}
      {to && me && unreached && (
        <small className="err">{t('borrow.unreached', { source: me.name, host: to.name, error: unreached })}</small>
      )}
      {to && all && !there && <small className="warn">{t('borrow.away', { host: to.name })}</small>}
      {there?.engine && there.engine.state !== 'ready' && (
        <small className="err">{t('sandbox.docker', { error: there.engine.error ?? '' })}</small>
      )}
      {to && (
        <>
          <Row
            id="borrow-commands"
            title={t('borrow.commands')}
            desc={t('borrow.commandsHint', { host: to.name })}
            wide
          >
            <textarea
              className="input mono"
              rows={3}
              aria-label={t('borrow.commands')}
              value={d.commands}
              onChange={(e) => put({ commands: e.target.value })}
            />
          </Row>
          <Row
            id="borrow-back"
            title={t('borrow.back')}
            desc={t('borrow.backHint')}
            wide
          >
            <textarea
              className="input mono"
              rows={2}
              aria-label={t('borrow.back')}
              value={d.back}
              onChange={(e) => put({ back: e.target.value })}
            />
          </Row>
          <Row
            id="borrow-env"
            title={t('borrow.env')}
            desc={t('borrow.envHint', { host: to.name })}
          >
            <Switch
              name="borrowEnv"
              aria-label={t('borrow.env')}
              checked={d.env}
              onChange={(e) => put({ env: e.target.checked })}
            />
          </Row>
          <small className="muted">{t('borrow.shared')}</small>
        </>
      )}
    </Sec>
  )
}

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
