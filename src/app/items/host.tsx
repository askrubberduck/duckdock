/** @jsxImportSource react */
import { allows, deviceRow } from '../../client/agents/login.ts'
import { loginAuth, LOGINS } from '../../client/agents/native.ts'
import { hostLook, restartText } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { urgentChat, waitingOf } from '../../client/sidebar.ts'
import { chatMark, MARKS, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { AGENTS, type HostStatus, isForgeCli } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { sshReason } from '../hosts/add-host.tsx'
import { hostSt } from '../marks.tsx'
import type { Dialog } from '../overlay.ts'
import type { SettingsTab } from '../settings/settings.tsx'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// What a host's menu runs: App's overlays and settings.
export type HostActions = {
  client: WsClient
  setDialog: (d: Dialog) => void
  addProject: (host: string) => void
  settings: (tab: SettingsTab, extra: { host: string }) => void
}

// A host's logins: each LOGINS kind, and on a remote host a device code; none its agent's config forbids (st:
// the host's status, once known).
export const loginsOf = (h: HostState, st?: HostStatus | null) => [
  ...LOGINS.filter((a) => allows(loginAuth(st, a), 'login') && (!st || !isForgeCli(a) || !!st.tools[a])).map((a) => ({
    a,
    device: false,
  })),
  ...AGENTS.filter((a) => deviceRow(h.name, a) && allows(st?.agents[a], 'login')).map((a) => ({ a, device: true })),
]
// A host's own acts, its menu's and its card's (panes/host-card.tsx): restart asks first; browser: none on local or a
// paired device (no url.open through a host there).
export const hostActs = (h: HostState, { client, setDialog }: Pick<HostActions, 'client' | 'setDialog'>) => ({
  reconnect: () => run(client.reconnectHost(h.name)),
  restartLabel: h.outdated
    ? `${hostLook(h).word}: ${t(h.outdated === 'hostd' ? 'side.restartHostd' : 'side.restartAnyway')}`
    : t('menu.restartHostd'),
  restart: () =>
    setDialog({
      k: 'confirm',
      text: restartText(h),
      label: t('confirm.restartBtn'),
      act: () => client.call(h.name, 'host.shutdown', { force: true }),
    }),
  browser: h.name === 'local' || isRemote ? undefined : () => run(client.openUrl(undefined, { host: h.name })),
})
export const hostMenu = (h: HostState, { client, setDialog, addProject, settings }: HostActions): MenuItems => {
  const acts = hostActs(h, { client, setDialog })
  return [
    ...(!h.connected
      ? [
          ...(h.error ? [{ label: h.error, glyph: <Icon name="alert" />, disabled: true }] : []),
          { label: t('menu.reconnect'), act: acts.reconnect },
          null,
        ]
      : []),
    { label: t('menu.addProjectHere'), disabled: !h.connected, act: () => addProject(h.name) },
    ...(acts.browser ? [{ label: t('menu.hostBrowser'), disabled: !h.connected, act: acts.browser }] : []),
    { label: t('menu.hostSettings'), act: () => settings('host', { host: h.name }) },
    ...(h.connected || !isRemote ? [null] : []),
    ...(h.connected ? [{ label: acts.restartLabel, act: acts.restart }] : []),
    ...(isRemote
      ? []
      : [
          h.name === 'local'
            ? {
                label: t('side.disableLocal'),
                danger: true,
                act: () =>
                  setDialog({
                    k: 'confirm',
                    text: t('confirm.disableLocal'),
                    label: t('settings.hosts.disable'),
                    act: () => run(client.enableHost(h.name, false)),
                  }),
              }
            : { label: t('side.disableHost'), act: () => run(client.enableHost(h.name, false)) },
          ...(h.name === 'local'
            ? []
            : [
                {
                  label: t('side.removeHost'),
                  danger: true,
                  act: () =>
                    setDialog({
                      k: 'confirm',
                      text: t('confirm.removeHost', { name: h.name }),
                      act: () => run(client.removeHost(h.name)),
                    }),
                },
              ]),
        ]),
  ]
}
// The switcher: a row per host (picking one switches), the current host's menu, Add host.
export const switcherItems = (
  { curHost, curH }: { curHost: string; curH: HostState | undefined },
  { switchHost, addHost, ...acts }: HostActions & { switchHost: (h: HostState) => void; addHost: () => void },
): MenuItems => [
  ...state.hosts.map((h) => {
    const { dot, word, down } = hostSt(h),
      n = waitingOf(h).length,
      working = markCounts(h).find((x) => x.m === 'working')?.n ?? 0
    return {
      label: h.name,
      mono: true,
      checked: h.name === curHost,
      title: h.error,
      act: () => h.name !== curHost && switchHost(h),
      glyph: (
        <span
          className={`dot ${dot}`}
          role="img"
          aria-label={word}
          title={word}
        />
      ),
      note: !h.connected ? (
        [down, ...(h.error ? [sshReason(h.error)] : [])].join(' · ')
      ) : (
        <>
          {[word, ...(working ? [tn('side.working', working)] : [])].join(' · ')}
          {n > 0 && (
            <>
              {' '}
              · <span className="badge solid">{n}</span> {tn('side.needYou', n)}
            </>
          )}
        </>
      ),
      end: !h.connected && (
        <button
          className="btn sm"
          onClick={() => run(acts.client.reconnectHost(h.name))}
        >
          {t('menu.reconnect')}
        </button>
      ),
    }
  }),
  null,
  ...(curH ? [{ label: t('side.hostActions', { host: curHost }), sub: hostMenu(curH, acts) }] : []),
  ...(isRemote ? [] : [{ label: t('cmd.addHost'), glyph: <Icon name="plus" />, act: addHost }]), // the Mac's hosts
]
// A host's chats outside archived workspaces by mark, most urgent first: the host switcher's counts; s: the one the host
// card's count opens (urgentChat: a working one before a bg one, then the latest). bg counts as working: MarkGlyph
// draws both as the same spinner, so two counts would read as one state split in two.
export const markCounts = (h: HostState) =>
  MARKS.flatMap((m) => {
    if (m === 'bg') return []
    const ss = h.sessions.filter((s) => {
      const c = chatMark(h.name, s)
      return (
        !h.workspaces.find((w) => w.id === s.workspace.id)?.archivedAt && (c === m || (m === 'working' && c === 'bg'))
      )
    })
    return ss.length ? [{ m, n: ss.length, s: urgentChat(h.name, ss)! }] : []
  })
