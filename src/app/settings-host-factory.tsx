/** @jsxImportSource react */
// Settings › Factory: one policy for all projects (the human's, 2026-12-15), in three blocks. Run and gate write the app
// layer (app: serve's dock.json, every host's); a client without it (a phone) writes the shown host's layer. on and the
// slots are each host's own (the app layer has neither): capacity writes a host group's to each connected host of the
// group. A project's own factory keys, roles, merge, auto-pass rules and the rest of the pools are the repo settings
// file's alone.
import { type From, OWN_CLEAR, policyOf } from '../client/factory-keys.ts'
import { FAC_ON, type FacOn, putHosts, setOnHosts, useCapacity, useOwnPolicy } from '../client/factory-reads.ts'
import { configOf, slotOf } from '../client/models.ts'
import { usePageRead } from '../client/scope.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { DockSettings } from '../protocol.ts'
import { ModelMenu } from './models.tsx'
import { Err, Mark, Row, useSave } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

export const chip = (f: From, struck = false) => (
  <span
    key={`${f}${struck}`}
    className={`src ${f}${struck ? ' struck' : ''}`}
    title={t(`factorySettings.fromTip.${f}`)}
  >
    {t(`factorySettings.from.${f}`)}
  </span>
)
const ROUNDS = ['1', '2', '3'] as const
// a Seg's choices and the current value, if a file sets one outside them: it shows picked, not blank
const withCur = (xs: readonly string[], n?: number) =>
  n === undefined || xs.includes(String(n)) ? xs : [...xs, String(n)].toSorted((a, b) => Number(a) - Number(b))

// app: writes a patch to the app layer; dock: dock.json, the app layer shown over the host's copy (a host a push missed
// has the old one). toHosts: the Hosts page, where a host's own values are.
export function FactoryPage({
  client,
  h,
  app,
  dock,
  toHosts,
}: {
  client: Pick<Client, 'call' | 'on'>
  h: HostState
  app?: (patch: unknown) => Promise<unknown>
  dock?: DockSettings
  toHosts?: () => void
}) {
  const host = h.name
  const { v: got, err, reload } = usePageRead(client.call, host, 'settings')
  const v = got && { ...got, ...(app && dock && { app: dock }) }
  const s = useSave()
  const put = (patch: unknown) => (app ? app(patch) : client.call(host, 'settings.setHost', { patch })).then(reload)
  const write = (patch: unknown) => void s.go(() => put(patch))
  const p = v && policyOf(v, !!app)
  const own = useOwnPolicy()
  return (
    <>
      <div className="hrow gap-2">
        <span className="xs muted">{t('factorySettings.lead')}</span>
        <span className="grow" />
        <Mark s={s} />
      </div>
      {!h.connected && <div className="banner warn">{t('factorySettings.offline', { host })}</div>}
      {v?.warning && <div className="banner warn">{v.warning}</div>}
      <Err e={s.err} />
      <Err
        e={h.connected ? err : ''}
        retry={reload}
      />
      {p && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.run')}</span>
          <Row
            id="factory-builder"
            title={t('factorySettings.row.builder')}
            desc={t('factorySettings.hint.builder')}
          >
            <ModelMenu
              call={client.call}
              host={host}
              value={slotOf(p.builder)}
              set={(x) => write(p.builderPatch(configOf(x)))}
              note={t('factorySettings.row.builder')}
            />
          </Row>
          <Row
            id="factory-retries"
            title={t('factorySettings.row.retries')}
            desc={t('factorySettings.hint.retries')}
          >
            <Seg
              name="factory-retries"
              label={t('factorySettings.row.retries')}
              value={String(p.retries)}
              onChange={(x) => write(p.retriesPatch(Number(x)))}
              options={withCur(ROUNDS, p.retries).map((x) => ({ value: x, label: x }))}
            />
          </Row>
          {app && !!own.length && (
            <div className="spread">
              <span className="xs muted">{t('factorySettings.own', { hosts: own.join(', ') })}</span>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => void s.go(() => putHosts(client.call, own, OWN_CLEAR))}
              >
                {t('factorySettings.ownClear')}
              </button>
            </div>
          )}
        </section>
      )}
      {p && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.gate')}</span>
          <Row
            id="factory-check"
            title={t('factorySettings.row.check')}
            desc={t('factorySettings.hint.check')}
          >
            <span className="meta">—</span>
          </Row>
          <Row
            id="factory-review"
            title={t('factorySettings.row.review')}
            desc={t('factorySettings.hint.review')}
          >
            <Switch
              aria-label={t('factorySettings.row.review')}
              checked={p.review}
              onChange={(e) => write(p.reviewPatch(e.target.checked))}
            />
          </Row>
        </section>
      )}
      {v && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.capacity')}</span>
          <Slots
            client={client}
            {...{ s, toHosts }}
          />
        </section>
      )}
    </>
  )
}

const SLOTS = ['1', '2', '3', '4'] as const
const ONS = Object.keys(FAC_ON) as FacOn[]
// Capacity by host group (useCapacity): a pick writes it to each connected host of the group; hosts of mixed values pick
// none.
function Slots({
  client,
  s,
  toHosts,
}: {
  client: Pick<Client, 'call' | 'on'>
  s: ReturnType<typeof useSave>
  toHosts?: () => void
}) {
  const rows = useCapacity(client)
  const set = (hosts: string[], factory: { wip: number } | { on: boolean | null }) =>
    s.go(() => setOnHosts(client.call, hosts, factory))
  if (!rows) return null
  const out = rows.flatMap((r) => r.out)
  return (
    <>
      <span className="xs muted">{t('factorySettings.slots.hint')}</span>
      <table className="table">
        <thead>
          <tr>
            <th>{t('factorySettings.slots.group')}</th>
            <th>{t('factorySettings.slots.enabled')}</th>
            <th>{t('factorySettings.slots.perHost')}</th>
            <th>{t('factorySettings.slots.total')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ g, hosts, wip, on, busy, total }) => (
            <tr key={g.id}>
              <td className={on === 'off' ? 'muted' : ''}>
                <b>{g.name}</b> <span className="meta">{t('factorySettings.slots.hosts', { n: hosts.length })}</span>
              </td>
              <td>
                {hosts.length ? (
                  <Seg
                    name={`on-${g.id}`}
                    label={`${g.name}: ${t('factorySettings.slots.enabled')}`}
                    value={on ?? ''}
                    onChange={(v) => {
                      const x = ONS.find((o) => o === v)
                      if (x) void set(hosts, { on: FAC_ON[x] })
                    }}
                    options={ONS.map((x) => ({ value: x, label: t(`factorySettings.on.${x}`) }))}
                  />
                ) : (
                  <span className="meta">—</span>
                )}
              </td>
              <td>
                {hosts.length ? (
                  <Seg
                    name={`slots-${g.id}`}
                    label={`${g.name}: ${t('factorySettings.slots.perHost')}`}
                    value={wip === undefined ? '' : String(wip)}
                    onChange={(v) => void set(hosts, { wip: Number(v) })}
                    options={withCur(SLOTS, wip).map((x) => ({ value: x, label: x }))}
                  />
                ) : (
                  <span className="meta">—</span>
                )}
              </td>
              <td className={`xs${on === 'off' ? ' muted' : ''}`}>
                {on === 'off' ? (
                  t('factorySettings.slots.off')
                ) : (
                  <>
                    <span className="dot ok" />{' '}
                    {t('factorySettings.slots.busy', {
                      busy,
                      total: total ?? t('factorySettings.slots.noCap'),
                    })}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!!out.length && (
        <div className="spread">
          <span className="xs muted">{t('factorySettings.slots.except', { hosts: out.join(', ') })}</span>
          {toHosts && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={toHosts}
            >
              {t('factorySettings.slots.manage')}
            </button>
          )}
        </div>
      )}
    </>
  )
}
