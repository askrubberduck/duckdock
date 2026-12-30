/** @jsxImportSource react */
// Settings › a host's Environment tab: its group's shared names and its own.
import { useEffect, useState } from 'react'

import { groupName } from '../../client/kits/look.ts'
import { useHostGroups } from '../../client/kits/reads.ts'
import { readKits, usePageRead } from '../../client/scope.ts'
import { envList, type HostRow, hostRowId, hostRows } from '../../client/settings/env-list.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { isRemote } from '../tauri.ts'
import { List, ListRow } from '../ui/list.tsx'
import { ConfirmDialog, Loading } from '../ui/ui.tsx'
import { EnvAdd, SecretValue, useVault } from './env-fields.tsx'
import { useHostSettings } from './host.tsx'
import { AutoField, ChipFold, Err, Mark, Sec, useSave } from './kit.tsx'

// The host's environment: one list of its group's shared names and its own (hostRows), each saved at once, one add
// form, then its shell under Advanced. toEnv: the Environment page, where the shared values are edited.
export function EnvTab({
  client,
  h,
  toEnv,
}: {
  client: Pick<WsClient, 'call' | 'on'>
  h: HostState
  toEnv: () => void
}) {
  const host = h.name
  const { v, hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const vault = useVault(client)
  const group = useHostGroups(vault.src)[host]
  useEffect(() => void readKits(client.call, host).catch(() => {}), [host])
  const { v: secrets, err: sErr, reload: reSecrets } = usePageRead(client.call, host, 'secrets')
  const secretsErr = h.connected ? sErr : '' // offline: the read's error is the down text, said above the tabs
  const s = useSave(),
    sh = useSave()
  const [typing, setTyping] = useState<string | null>(null) // a secret whose own value is typed in
  const [del, setDel] = useState<HostRow | null>(null) // an own value, its Remove asked
  if (!h.connected && !v) return <p className="muted">{t('settings.host.noData')}</p>
  const shared = envList({ entries: vault.v?.entries ?? [], groups: vault.groups })
  // its own values as soon as its settings are known (offline: the kept ones); its group's join when the group is
  const rows = hs ? hostRows(shared, group, hs.env ?? {}, secrets ?? []) : null
  const gname = vault.groups && group && groupName(vault.groups, group)
  const env = (name: string, x: string | null) => s.go(() => setHost({ env: { [name]: x } }))
  const fromWord = (r: HostRow) =>
    r.from === 'group'
      ? t('env.fromGroup', { group: gname ?? '…' })
      : t(r.from === 'over' ? 'env.fromOver' : 'env.fromOwn')
  const secret = (p: () => Promise<unknown>) => s.go(() => p().then(reSecrets))
  const link = (r: HostRow, word: string, act: () => unknown) => (
    <button
      type="button"
      className="link"
      aria-label={`${word}: ${r.name}`}
      onClick={act}
    >
      {word}
    </button>
  )
  return (
    <>
      <Sec
        id="env"
        title={t('settings.env.title')}
        head={
          <>
            {gname && <span className="badge">{t('env.fromGroup', { group: gname })}</span>}
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <p className="muted">{t('env.hostHint', { host })}</p>
        <Err
          e={err || s.err || vault.err || secretsErr}
          retry={err ? reload : secretsErr && !s.err && !vault.err ? reSecrets : undefined}
        />
        <Loading on={loading || (h.connected && !secrets && !secretsErr)} />
        {!!rows?.length && (
          <List
            label={t('settings.env.title')}
            // a phone's: two columns, the source under the name (as Shared's)
            cols={
              isRemote
                ? 'minmax(0, 1fr) minmax(0, 1.2fr)'
                : 'minmax(120px, 1fr) minmax(150px, 1.6fr) minmax(110px, 1fr)'
            }
            act={isRemote ? '128px' : '160px'}
            head={isRemote ? undefined : [t('env.col.name'), t('env.col.value'), t('env.col.from')]}
          >
            {rows.map((r) => (
              <ListRow
                key={hostRowId(r)}
                id={hostRowId(r)}
                name={r.name}
                off={r.from === 'group'}
                cells={[
                  <span
                    key="n"
                    className={isRemote ? 'trunc' : 'mono'}
                  >
                    {isRemote ? (
                      <>
                        <span className="mono">{r.name}</span>
                        <br />
                        <span className="muted">{fromWord(r)}</span>
                      </>
                    ) : (
                      r.name
                    )}
                  </span>,
                  r.kind === 'secret' ? (
                    typing === r.name ? (
                      <SecretValue
                        key="v"
                        name={r.name}
                        busy={s.busy}
                        label={t('settings.secrets.save')}
                        save={(value) =>
                          secret(() => client.call(host, 'secret.set', { name: r.name, value })).then(
                            (ok) => (ok && setTyping(null), ok),
                          )
                        }
                      />
                    ) : (
                      <span
                        key="v"
                        className="badge"
                      >
                        {t('vault.secret')}
                      </span>
                    )
                  ) : r.from === 'group' ? (
                    <span
                      key="v"
                      className="mono trunc"
                    >
                      {r.value}
                    </span>
                  ) : (
                    <AutoField
                      key="v"
                      label=""
                      aria-label={r.name}
                      className="mono"
                      raw
                      value={r.value ?? ''}
                      disabled={isRemote}
                      // over the shared: empty gives it back; an own one keeps an empty value
                      save={(x) => env(r.name, r.from === 'over' ? x || null : x)}
                    />
                  ),
                  ...(isRemote ? [] : [<span key="from">{fromWord(r)}</span>]),
                ]}
                action={
                  isRemote && r.kind === 'var' ? null : r.from === 'group' ? (
                    link(r, t('env.own'), () =>
                      r.kind === 'var' ? void env(r.name, r.value ?? '') : setTyping(r.name),
                    )
                  ) : r.from === 'over' ? (
                    // over the group's value: the host's falls back to its group's, not every host's
                    link(r, t('env.asGroup'), () =>
                      r.kind === 'var'
                        ? void env(r.name, null)
                        : void secret(() => client.call(host, 'secret.delete', { name: r.name })),
                    )
                  ) : (
                    <span className="row">
                      {r.kind === 'secret' && (
                        <button
                          className="btn sm"
                          onClick={() => setTyping(r.name)}
                        >
                          {t('settings.secrets.replace')}
                        </button>
                      )}
                      <button
                        className="btn sm danger"
                        onClick={() => setDel(r)}
                      >
                        {t('common.remove')}
                      </button>
                    </span>
                  )
                }
              />
            ))}
          </List>
        )}
        {isRemote && <div className="banner warn">{t('env.phone')}</div>}
        <EnvAdd
          vars={!isRemote}
          busy={s.busy}
          has={(kind, name) => !!rows?.some((r) => r.kind === kind && r.name === name && r.from !== 'group')}
          add={(kind, name, x) =>
            kind === 'var' ? env(name, x) : secret(() => client.call(host, 'secret.set', { name, value: x }))
          }
        />
        <small className="muted">
          {t('env.sharedNote')}{' '}
          <button
            type="button"
            className="link"
            onClick={toEnv}
          >
            {t('settings.page.env')}
          </button>
        </small>
        {del && (
          <ConfirmDialog
            text={
              del.kind === 'secret'
                ? t('confirm.removeSecret', { name: del.name })
                : t('tui.env.removeAsk', { name: del.name, host })
            }
            close={() => setDel(null)}
            act={() =>
              del.kind === 'secret'
                ? secret(() => client.call(host, 'secret.delete', { name: del.name }))
                : env(del.name, null)
            }
          />
        )}
      </Sec>
      {hs && (
        <section className="section">
          <ChipFold
            title={t('devices.advanced')}
            chips={[`${t('settings.adv.shellLabel')} ${hs.shell || '$SHELL'}`]}
            mark={<Mark s={sh} />}
          >
            <Err e={sh.err} />
            <AutoField
              label={t('settings.adv.shell')}
              value={hs.shell ?? ''}
              placeholder="$SHELL"
              className="mono"
              name="shell"
              hint={t('settings.adv.shellHint')}
              save={(x) => sh.go(() => setHost({ shell: x || null }))}
            />
          </ChipFold>
        </section>
      )}
    </>
  )
}
