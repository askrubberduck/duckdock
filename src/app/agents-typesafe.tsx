/** @jsxImportSource react */
// Settings › Agents › TypeSafe: the factory's decision model on every host, a row per host with its key and model.
import { saveKey } from '../client/env-list.ts'
import { typesafeOf } from '../client/models.ts'
import { usePageRead } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { TYPESAFE_MODEL, TYPESAFE_URL, type HostSettings, type Result } from '../protocol.ts'
import { KeyField } from './agent-providers.tsx'
import { HostWarning, useHostSettings } from './settings-host.tsx'
import { AutoField, Err, Mark, Sec, useLoad, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow } from './ui/list.tsx'
import { Chip } from './ui/menu.tsx'

type Chip = 'unknown' | 'offline' | 'keySet' | 'noKey'
const CHIP_CLASS: Record<Chip, string> = { unknown: '', offline: '', keySet: 'ok', noKey: 'warn' }

// TypeSafe on every host, as the agents' tabs list them: a row per host with its key chip and model; a click opens
// that host's sections (TypeSafe) under it.
export function TypeSafeHosts({
  client,
  open,
  setOpen,
}: {
  client: Client
  open: string | null
  setOpen: (host: string | undefined) => void
}) {
  return (
    <Sec
      id="hosts"
      title={t('agents.hosts')}
    >
      <List
        label={t('agents.hosts')}
        cols="minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 2fr)"
        head={[t('agents.col.host'), t('agents.col.status'), t('agents.typesafe.model')]}
        open={open ?? undefined}
        setOpen={setOpen}
      >
        {state.hosts.map((h) => (
          <TypeSafeRow
            key={h.name}
            client={client}
            h={h}
          />
        ))}
      </List>
    </Sec>
  )
}

// One host's row: its settings and secrets, read here so the chip follows a key saved in the body.
export function TypeSafeRow({ client, h }: { client: Client; h: HostState }) {
  const host = h.name
  const { hs, err, setHost } = useHostSettings(client, h)
  const { v: secrets, err: secretsErr, reload: reloadSecrets } = usePageRead(client.call, host, 'secrets')
  const key = typesafeOf(hs ?? {}).provider.key,
    set = !!secrets?.some((x) => x.name === key)
  const chip: Chip = !h.connected ? 'offline' : !secrets ? 'unknown' : set ? 'keySet' : 'noKey'
  return (
    <ListRow
      id={host}
      name={host}
      cells={[
        host,
        <span
          key="status"
          className={`badge ${CHIP_CLASS[chip]}`}
          title={h.error || secretsErr || undefined}
        >
          {t(`agents.chip.${chip}`)}
        </span>,
        <span
          key="model"
          className="muted mono"
        >
          {hs ? typesafeOf(hs).provider.model : '—'}
        </span>,
      ]}
      body={
        <fieldset
          className="host-page"
          disabled={!h.connected}
        >
          <HostWarning
            client={client}
            h={h}
          />
          <Err e={err} />
          <TypeSafe
            client={client}
            h={h}
            hs={hs ?? {}}
            setHost={setHost}
            set={set}
            reloadSecrets={reloadSecrets}
            secrets={secrets}
          />
        </fieldset>
      }
    />
  )
}

// TypeSafe on the host: the System One decisions API the factory's watch and decide may use (protocol.ts GateConfig), not a
// chat agent. Its key, model and base URL HostSettings.decision.typesafe's (typesafeOf); its key TYPESAFE_KEY by default.
function TypeSafe({
  client,
  h,
  hs,
  setHost,
  secrets,
  set,
  reloadSecrets,
}: {
  client: Client
  h: HostState
  hs: HostSettings
  setHost: (p: unknown) => Promise<unknown>
  secrets: Result<'secret.list'> | null
  set: boolean
  reloadSecrets: () => Promise<void>
}) {
  const host = h.name,
    s = useSave(),
    sign = useSave(),
    ts = typesafeOf(hs),
    key = ts.provider.key
  const save = (value: string | null | undefined, all?: boolean) =>
    sign.go(async () => {
      if (value) await saveKey(client.call, client.on, host, key, value, all ?? true)
      if (value === null) await client.call(host, 'secret.delete', { name: key })
      await reloadSecrets()
    })
  // The models the API lists, asked each time the tab opens with a key set (and when the URL or the key changes); a
  // failure keeps the text field.
  const own = ts.own,
    url = own?.url
  const [listed, listErr] = useLoad(
    (): Promise<Result<'typesafe.models'> | null> =>
      h.connected && set ? client.call(host, 'typesafe.models', {}) : Promise.resolve(listed),
    [host, h.connected, url, set],
    [host, url, set],
  )
  const model = own?.model ?? '',
    names = listed?.models ?? [],
    listFail = listed?.error || listErr
  const field = (k: 'model' | 'url', placeholder: string, disabled = false) => (
    <AutoField
      label={t(`agents.typesafe.${k}`)}
      value={own?.[k] ?? ''}
      save={(v) => s.go(() => setHost(ts.patch({ [k]: v || null })))}
      placeholder={placeholder}
      className="mono"
      name={`typesafe-${k}`}
      disabled={disabled}
    />
  )
  return (
    <Sec
      id="signin"
      title={t('agents.signin')}
      head={
        <>
          <span className="grow" />
          <Mark s={sign} />
          <Mark s={s} />
        </>
      }
    >
      <KeyField
        name={key}
        envVar={key}
        secrets={secrets}
        used={set}
        noRef
        save={(v, _, all) => save(v, all)}
      />
      {names.length ? (
        <div className="field">
          <span>{t('agents.typesafe.model')}</span>
          <Chip
            name="typesafe-model"
            value={model}
            options={[
              { value: '', label: `${t('common.default')} · ${TYPESAFE_MODEL}` },
              ...(model && !names.includes(model) ? [model] : []).concat(names).map((m) => ({ value: m, label: m })),
            ]}
            onChange={(v) => void s.go(() => setHost(ts.patch({ model: v || null })))}
          />
        </div>
      ) : (
        <>
          {field('model', TYPESAFE_MODEL)}
          {listFail && <small className="muted">{t('agents.typesafe.modelsFailed', { error: listFail })}</small>}
        </>
      )}
      {field('url', TYPESAFE_URL, isRemote)}
      <small className="muted">{t('agents.typesafe.note')}</small>
      <Err e={sign.err || s.err} />
    </Sec>
  )
}
