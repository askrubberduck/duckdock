/** @jsxImportSource react */
// The forges' access on Settings › Git: the CLIs' sign-in on every host, the tokens of those with no CLI in a host's row.
import { usePageRead } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { FORGE_CLIS, FORGE_TOKENS, FORGES, secretRef, TOKEN_FORGES } from '../../protocol.ts'
import { type AgentsPage } from '../agents/agents.tsx'
import { HostsTable } from '../agents/hosts.tsx'
import { KeyField } from '../agents/providers.tsx'
import { useHostStatuses } from '../hooks/use-host-statuses.ts'
import { isRemote } from '../tauri.ts'
import { useHostSettings } from './host.tsx'
import { AutoField, useSave, Sec, Mark, Err } from './kit.tsx'

// Each forge CLI's sign-in on every host (FORGE_CLIS): one table a forge.
export function ForgeSignin({
  client,
  login,
  logout,
  install,
}: { client: Client } & Pick<Parameters<typeof AgentsPage>[0], 'login' | 'logout' | 'install'>) {
  const { sts, ask } = useHostStatuses(client)
  return (
    state.hosts.length > 0
    && FORGE_CLIS.map((cli) => (
      <HostsTable
        key={cli}
        id={cli}
        hosts={state.hosts}
        sts={sts}
        recheck={(n) => void ask(n, true)}
        login={(on, device) => login(on, cli, device)}
        logout={(on) => logout(on, cli)}
        install={install}
      />
    ))
  )
}

// One host's tokens of the forges with no CLI (FORGE_TOKENS): each a secret that the host's env names; the rest of such
// a forge's variables (an organization, an email) is plain env. Never the shared list: its copy comes to the host later or
// not at all, and a reference with no secret fails the whole host env.
export function ForgeTokens({ client, h }: { client: Client; h: HostState }) {
  const { hs, err, setHost } = useHostSettings(client, h)
  const { v: secrets, err: secretsErr, reload } = usePageRead(client.call, h.name, 'secrets')
  const s = useSave(),
    key = useSave()
  const setEnv = (k: string, v: string | null) => setHost({ env: { [k]: v } })
  // the reference goes before its secret does: the env never names a deleted one
  const save = (k: string) => (value: string | null | undefined, use: boolean) =>
    key.go(async () => {
      if (value) await client.call(h.name, 'secret.set', { name: k, value })
      const ref = use ? secretRef(k) : null
      if (ref !== (hs?.env?.[k] ?? null)) await setEnv(k, ref)
      if (value === null) await client.call(h.name, 'secret.delete', { name: k })
      await reload()
    })
  return (
    <Sec
      id="forgeTokens"
      title={t('settings.git.tokens')}
      head={
        <>
          <span className="grow" />
          <Mark s={key} />
          <Mark s={s} />
        </>
      }
    >
      <small className="muted">{t('settings.git.tokensNote')}</small>
      <Err e={err || secretsErr || key.err || s.err} />
      {hs
        && TOKEN_FORGES.map((f) => {
          const [token, ...rest] = FORGE_TOKENS[f].env
          return (
            <div key={f}>
              <b>{FORGES[f].name}</b>
              {/* one token action at a time: a token in removal may not be used again */}
              <fieldset
                className="host-page"
                disabled={key.busy}
              >
                <KeyField
                  name={token}
                  envVar={token}
                  secrets={secrets}
                  own
                  used={hs.env?.[token] === secretRef(token)}
                  save={save(token)}
                />
              </fieldset>
              {rest.map((k) => (
                <AutoField
                  key={k}
                  label={k}
                  value={hs.env?.[k] ?? ''}
                  save={(v) => s.go(() => setEnv(k, v || null))}
                  hint={t(`settings.git.tokenEnv.${k}`)}
                  className="mono"
                  name={k}
                  disabled={isRemote}
                />
              ))}
            </div>
          )
        })}
    </Sec>
  )
}
