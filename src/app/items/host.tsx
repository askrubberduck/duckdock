/** @jsxImportSource react */
import { allows, deviceRow } from '../../client/agent-login.ts'
import { hostLook, restartText } from '../../client/look.ts'
import { loginAuth, LOGINS } from '../../client/native.ts'
import { urgentChat, waitingOf } from '../../client/sidebar.ts'
import { byActivity, chatMark, MARKS, state, wsLabel } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { AGENTS, type HostStatus, type Session } from '../../protocol.ts'
import { run, sshReason, type Client, type Overlay } from '../modals.tsx'
import type { SettingsTab } from '../settings.tsx'
import { hostSt, MarkGlyph } from '../side.tsx'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// What a host's menu runs: App's overlays and settings.
export type HostActions = {
  client: Client
  setOverlay: (o: Overlay) => void
  addProject: (host: string) => void
  settings: (tab: SettingsTab, extra: { host: string }) => void
}
export type SummaryActions = {
  client: Client
  switchHost: (h: HostState) => void
  pickProject: (host: string, id: string) => void
  pickChat: (host: string, s: Session) => void
  pickWs: (host: string, wsId: string) => void
}

// A host's logins: each LOGINS kind, and on a remote host codex's device code; none its agent's config forbids (st:
// the host's status, once known).
export const loginsOf = (h: HostState, st?: HostStatus | null) => [
  ...LOGINS.filter((a) => allows(loginAuth(st, a), 'login')).map((a) => ({ a, device: false })),
  ...AGENTS.filter((a) => deviceRow(h.name, a) && allows(st?.agents[a], 'login')).map((a) => ({ a, device: true })),
]
export const hostMenu = (h: HostState, { client, setOverlay, addProject, settings }: HostActions): MenuItems => [
  ...(!h.connected && h.error ? [{ label: h.error, glyph: <Icon name="alert" />, disabled: true }, null] : []),
  ...(!h.connected ? [{ label: t('menu.reconnect'), act: () => run(client.reconnectHost(h.name)) }] : []),
  ...(h.connected
    ? [
        {
          label: h.outdated
            ? `${hostLook(h).word}: ${t(h.outdated === 'hostd' ? 'side.restartHostd' : 'side.restartAnyway')}`
            : t('menu.restartHostd'),
          act: () =>
            setOverlay({
              k: 'confirm',
              text: restartText(h),
              label: t('confirm.restartBtn'),
              act: () => client.call(h.name, 'host.shutdown', { force: true }),
            }),
        },
        ...(h.outdated ? [null] : []),
      ]
    : []),
  { label: t('menu.addProjectHere'), disabled: !h.connected, act: () => addProject(h.name) },
  { label: t('menu.hostSettings'), act: () => settings('host', { host: h.name }) },
  { label: t('menu.agents'), act: () => settings('agents', { host: h.name }) },
  // a paired device: no browser through a host (url.open), no host turned off or removed (the Mac's hosts)
  ...(h.name === 'local' || isRemote
    ? []
    : [
        {
          label: t('menu.hostBrowser'),
          disabled: !h.connected,
          act: () => run(client.openUrl(undefined, { host: h.name })),
        },
      ]),
  ...(isRemote
    ? []
    : [
        null,
        h.name === 'local'
          ? {
              label: t('side.disableLocal'),
              danger: true,
              act: () =>
                setOverlay({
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
                  setOverlay({
                    k: 'confirm',
                    text: t('confirm.removeHost', { name: h.name }),
                    act: () => client.removeHost(h.name),
                  }),
              },
            ]),
      ]),
]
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
      checked: h.name === curHost,
      title: h.error,
      act: () => h.name !== curHost && switchHost(h),
      glyph: <span className={`dot ${dot}`} />,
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
          className="sm"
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
// The status bar's summary: every host › project › workspace with its most urgent chat's mark. A host switches there
// (a down one's Reconnect), a project opens, a workspace opens that chat (none: the workspace).
export const summaryItems = (
  curHost: string,
  { client, switchHost, pickProject, pickChat, pickWs }: SummaryActions,
): MenuItems =>
  state.hosts.flatMap((h, i) => {
    const { dot, word } = hostSt(h),
      wss = h.workspaces.filter((w) => !w.archivedAt)
    return [
      ...(i ? [null] : []),
      {
        label: h.name,
        hint: word,
        title: h.error,
        act: () => h.name !== curHost && switchHost(h),
        glyph: <span className={`dot ${dot}`} />,
        end: !h.connected && (
          <button
            className="sm"
            onClick={() => run(client.reconnectHost(h.name))}
          >
            {t('menu.reconnect')}
          </button>
        ),
      },
      ...h.projects.flatMap((p) => [
        {
          label: p.name,
          act: () => pickProject(h.name, p.id),
          glyph: (
            <span className="mi-ind">
              <Icon
                name="folder"
                size={12}
              />
            </span>
          ),
        },
        ...byActivity(
          h,
          wss.filter((w) => w.projectId === p.id),
        ).map((w) => {
          const ss = h.sessions.filter((s) => s.workspace.id === w.id),
            s = urgentChat(h.name, ss),
            m = s && chatMark(h.name, s)
          return {
            label: wsLabel(w),
            hint: m && t(`mark.${m}`),
            act: () => (m ? pickChat(h.name, s!) : pickWs(h.name, w.id)),
            glyph: (
              <span className="mi-ind2">
                <MarkGlyph m={m} />
              </span>
            ),
          }
        }),
      ]),
    ]
  })
// A host's chats outside archived workspaces (the summary menu's) by mark, most urgent first: the status bar's counts.
// bg counts as working: MarkGlyph draws both as the same spinner, so two counts would read as one state split in two.
export const markCounts = (h: HostState) =>
  MARKS.flatMap((m) => {
    if (m === 'bg') return []
    const n = h.sessions.filter((s) => {
      const c = chatMark(h.name, s)
      return (
        !h.workspaces.find((w) => w.id === s.workspace.id)?.archivedAt && (c === m || (m === 'working' && c === 'bg'))
      )
    }).length
    return n ? [{ m, n }] : []
  })
