// The host popup's agents over ACP: a row for each one there, with its acts, and the two ways to add one:
// the catalog's menu and the human's own command.
import { acpHere, acpName, acpSettings, addOwn, argvOf, ownId } from '../../client/acp.ts'
import { versionLook } from '../../client/installs.ts'
import { agentGap } from '../../client/models.ts'
import { loadModels, loadStatus, peekModels, readHost, readModels, readSettings, scope } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type AcpId, defaultPermissionOf, type HostStatus, PERMISSIONS, toolOn } from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { C } from '../views.tsx'
import { installRow } from './host.ts'
import { type Item, note, type Run, type SetPop, sure } from './pop.ts'

type Acts = { call: Client['call']; run: Run; setPop: SetPop } & Pick<Away, 'login' | 'install'>

export function acpItems(
  { host, st }: { host: string; st: HostStatus | null },
  { call, run, setPop, login }: Omit<Acts, 'install'>,
): Item[] {
  const reread = () => Promise.all([readSettings(call, host), loadStatus(call, host, true)])
  const put = (a: AcpId, x: unknown) => call(host, 'settings.setHost', { patch: { agents: { [a]: x } } }).then(reread)
  const rows = acpHere(host).map((a): Item => {
    loadModels(call, host, a) // says whether it waits for a sign-in
    const tool = st && toolOn(st, a),
      v = versionLook(host, a, tool)
    if (v.run) return installRow(host, a, tool, () => {})
    const gap = agentGap(a, host, st),
      { error, login: cmd } = peekModels(host, a) ?? {}
    return {
      id: `acp/${a}`,
      left: [acpName(a), v.current].filter(Boolean).join('  '),
      right:
        gap === 'notInstalled'
          ? t('agents.status.notInstalled')
          : gap === 'off'
            ? t('agents.off')
            : gap
              ? t('agents.needLogin')
              : '',
      ...(gap === 'notSignedIn' && { fg: C.warn }),
      run: () => {
        const own = acpSettings(host, a),
          set = scope.read('hosts').by[host]?.reads.settings?.v,
          perm = defaultPermissionOf(set?.app, set?.host, a, false),
          next = PERMISSIONS[(PERMISSIONS.indexOf(perm) + 1) % PERMISSIONS.length]!,
          off = !!own?.off
        const acts: [key: string, label: string, go: () => unknown][] = [
          ...(cmd
            ? [
                ['s', `${t('agents.login')}: ${cmd.join(' ')}`, () => run(login(host, a))] as [
                  string,
                  string,
                  () => unknown,
                ],
              ]
            : []),
          ['c', t('host.check'), () => run(Promise.all([readModels(call, host, a), reread()]))],
          [
            'p',
            `${t('settings.agents.defaultPermission')}: ${t(`perm.${perm}`)} → ${t(`perm.${next}`)}`,
            () => run(put(a, { defaultPermission: next })),
          ],
          [
            'o',
            t(off ? 'agents.enableOn' : 'agents.disableOn', { host }),
            () => run(put(a, { off: off ? null : true })),
          ],
          [
            'x',
            t('acp.removeFrom', { host }),
            () => sure(setPop, t('acp.removeAsk', { agent: acpName(a), host }), () => run(put(a, null))),
          ],
        ]
        setPop((m) => ({
          k: 'choose',
          title: acpName(a),
          text: [...(error ? [error] : []), ...acts.map(([key, label]) => `${key}  ${label}`)].join('\n'),
          opts: Object.fromEntries(acts.map(([key, , go]) => [key, go])),
          hint: t('tui.acp.keys'),
          at: Date.now(),
          up: m ?? undefined,
        }))
      },
    }
  })
  // hostd before 0.15.0 knows no such agent
  if (st && !st.acp) return [note(t('acp.oldHost'))]
  return [
    ...rows,
    {
      id: 'acp/catalog',
      left: t('acp.fromCatalog'),
      right: '',
      run: () => {
        void readHost(call, host, 'catalog').catch(() => {})
        setPop((m) => ({ k: 'menu', kind: 'acpCatalog', q: '', idx: 0, host, up: m ?? undefined }))
      },
    },
    { id: 'acp/own', left: t('acp.own'), right: '', run: () => askOwn(host, { call, run, setPop }) },
  ]
}

// The human's own: its name, then its command, checked there. One that does not answer is added on a y.
function askOwn(host: string, { call, run, setPop }: Pick<Acts, 'call' | 'run' | 'setPop'>) {
  const line = (text: string, save: (v: string) => Promise<unknown>, hint?: string) =>
    setPop((m) => ({ k: 'rename', text, q: '', save, up: m ?? undefined, ...(hint && { note: hint }) }))
  line(t('acp.name'), async (v) => {
    const name = v.trim()
    if (!name) throw new Error(t('acp.nameEmpty'))
    line(
      t('acp.command'),
      async (l) => {
        const own = { name, command: argvOf(l) },
          id = ownId(name, own.command)
        const why = await addOwn(call, host, id, own)
        if (why)
          setPop((m) => ({
            k: 'choose',
            text: `${host}: ${why}\n${t('acp.anywayAsk')}`,
            opts: { y: () => run(addOwn(call, host, id, own, true)) },
            at: Date.now(),
            up: m ?? undefined,
          }))
      },
      t('acp.commandHint'),
    )
  })
}

// The host's catalog: ⏎ installs one, after a y where nothing vouches for its archive.
export function acpCatalogItems(
  { host }: { host: string },
  { run, setPop, install }: Pick<Acts, 'run' | 'setPop' | 'install'>,
): Item[] {
  const r = scope.read('hosts').by[host]?.reads.catalog
  if (!r?.v) return [note(r?.err ?? t('common.loading'), r?.err ? C.err : C.dim)]
  return r.v.agents.map((x): Item => {
    const have = !!acpSettings(host, x.id)
    return {
      id: x.id,
      left: `${x.name}  ${x.version}`,
      right: have ? t('acp.added') : x.by ? t(`acp.by.${x.by}`) : t('acp.noBuild'),
      ...((have || !x.by) && { fg: C.dim, keep: true }),
      ...(!have
        && x.by && {
          run: () =>
            x.unverified
              ? setPop((m) => ({
                  k: 'choose',
                  text: t('acp.unverified'),
                  opts: { y: () => void run(install(host, x.id)) },
                  at: Date.now(),
                  up: m ?? undefined,
                }))
              : run(install(host, x.id)),
        }),
    }
  })
}
