import { type Installable } from '../../client/install.ts'
import { LOGINS, loginName } from '../../client/native.ts'
import { state } from '../../client/store.ts'
import { systemRows } from '../../client/system.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { VERSION, STYLES } from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { type FactorySettings } from '../hooks/use-factory-settings.ts'
import { type HostInfo } from '../hooks/use-host-info.ts'
import { width } from '../keys.ts'
import { C } from '../views.tsx'
import { type Item, type Run } from './pop.ts'

// The help and host popups' first rows: this client's and the host's hostd's full versions.
export function verItems({ host }: { host?: string }): Item[] {
  const v = host && state.hosts.find((h) => h.name === host)?.version
  return [
    { left: `duckdock ${VERSION}`, right: '', fg: C.dim, keep: true },
    ...(host ? [{ left: `hostd ${v || '?'}`, right: host, fg: C.dim, keep: true }] : []),
  ]
}
// The host popup's rows: log in each agent and GitHub (codex by device code too, remote), install what is missing, update what is old,
// its factory settings (the factory's lab on), then the machine's facts.
export function hostItems(
  { host, sys, style, missing, lab }: { host: string; lab?: boolean } & Pick<HostInfo, 'sys' | 'style' | 'missing'>,
  {
    call,
    run,
    login,
    install,
    setStyle,
    openFacSettings,
  }: { call: Client['call']; run: Run; setStyle: HostInfo['setStyle'] } & Pick<Away, 'login' | 'install'>
    & Pick<FactorySettings, 'openFacSettings'>,
): Item[] {
  const facts: [string, string][] =
    sys?.host !== host ? [[t('common.loading'), '']] : sys.err ? [[sys.err, '']] : systemRows(sys.s!)
  const pad = Math.max(...facts.map(([k]) => width(k)))
  return [
    ...verItems({ host }),
    ...LOGINS.map((kind) => ({
      left: t('tui.loginRow', { agent: loginName(kind) }),
      right: '',
      run: () => run(login(host, kind)),
    })),
    ...(host !== 'local' ? [{ left: t('tui.deviceRow'), right: '', run: () => run(login(host, 'codex', true)) }] : []),
    ...(style?.host === host
      ? [
          {
            left: `${t('settings.style')}: ${t(`settings.style.${style.v}`)} · ${t(`settings.style.${style.v}Hint`)}`,
            right: '↻',
            keep: true,
            run: () => {
              const v = STYLES[(STYLES.indexOf(style.v) + 1) % STYLES.length]!
              void run(
                call(host, 'settings.setHost', { patch: { style: v === 'askrubberduck' ? null : v } }).then(() =>
                  setStyle({ host, v }),
                ),
              )
            },
          },
        ]
      : []),
    ...(lab ? [{ left: t('factorySettings.open'), right: '', run: () => openFacSettings(host) }] : []),
    ...(missing?.host === host ? (missing.tools as Installable[]) : []).map((tool) => ({
      left: t('tui.installRow', { tool }),
      right: '',
      run: () => run(install(host, tool)),
    })),
    ...(missing?.host === host
      ? (Object.entries(state.updates.get(host)?.latest ?? {}) as [Installable, string][])
      : []
    )
      .filter(([tool]) => missing!.st.tools[tool])
      .map(([tool, version]) => ({
        left: t('tui.updateRow', { tool, version }),
        right: '',
        run: () => run(install(host, tool, { via: missing!.st.tools[tool]!.via })),
      })),
    ...facts.map(([k, v]) => ({
      left: `${k.padEnd(pad)}  ${v}`,
      right: '',
      fg: sys?.err ? C.err : C.dim,
      keep: true,
    })),
  ]
}
