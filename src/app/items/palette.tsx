/** @jsxImportSource react */
import { loginName, type LoginKind } from '../../client/agents/native.ts'
import { ago } from '../../client/format.ts'
import { prRole, prWords, agentName } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { holderOf } from '../../client/prs/prs.ts'
import { peekStatus } from '../../client/scope.ts'
import { hostProjects } from '../../client/sidebar.ts'
import { find, hitPath, key, marksOf, state, wsLabel, type WsParams } from '../../client/store.ts'
import { reposIn } from '../../client/task-folder.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { labsTyped } from '../../lib/labs.ts'
import type { Project, ProjectId, PullRequest, Session, Workspace } from '../../protocol.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { kbd } from '../keys.ts'
import { MarkGlyph } from '../marks.tsx'
import { prefs } from '../prefs.ts'
import type { SettingsTab } from '../settings/settings.tsx'
import { shelf } from '../shared.ts'
import { marked } from '../sidebar/row.tsx'
import { isRemote } from '../tauri.ts'
import type { PickItem } from '../ui/menu.tsx'
import { loginsOf } from './host.tsx'

// cmds: the keymap's commands; wsRow: the open workspace; curStack: its PR's stack.
type PaletteModel = {
  curHost: string
  wsRow: WsRow | undefined
  curStack: PullRequest[] | null
  cmds: Cmd[]
  msgs?: (PickItem & { run: () => void })[] // the message hits' group (items/search.tsx), after the workspaces
}
export type PaletteActions = {
  addProject: (host: string, q?: string) => void
  pickWs: (host: string, wsId: string) => void
  pickChat: (host: string, s: Session) => void
  switchPr: (h: HostState, w: Workspace, pr: PullRequest) => Promise<unknown>
  createWs: (host: string, p: Project, v: WsParams) => Promise<unknown>
  newWsIn: (host: string, p: Project) => unknown
  projectSettings: (host: string, id: ProjectId) => void
  settings: (tab: SettingsTab, extra: { host: string }) => void
  login: (host: string, kind: LoginKind, device: boolean) => unknown
  hostBrowser: (host: string) => unknown
  prsOf: (host: string, projectId: ProjectId) => PullRequest[]
}

// A keyboard command: key is e.key with ⌘ (an upper-case letter means ⌘⇧). bare: a key without ⌘, shown as is (its
// own handler takes it). off: not applicable now. The palette's actions and the keymap both list this table.
export interface Cmd {
  id: string
  key?: string
  bare?: string
  label: string
  run: () => void
  off?: boolean
  keywords?: string
  over?: boolean // runs over an open overlay too (the window's zoom)
}

// A new workspace in the project: any in a git one; in a folder, a task in its repositories, else only while it has no
// folder workspace.
export const canAddWs = (h: HostState, p: Project) =>
  p.git || reposIn(h, p).length > 0 || !h.workspaces.some((w) => w.projectId === p.id && w.mode === 'folder')

// Palette: everything findable, in group order; recent workspaces first.
export function paletteItems(
  q: string,
  { curHost, wsRow, curStack, cmds, msgs = [] }: PaletteModel,
  {
    addProject,
    pickWs,
    pickChat,
    switchPr,
    createWs,
    newWsIn,
    projectSettings,
    settings,
    login,
    hostBrowser,
    prsOf,
  }: PaletteActions,
): (PickItem & { run: () => void })[] {
  const wss = state.hosts
    .flatMap((h) => h.workspaces.map((w) => ({ h, w, p: h.projects.find((p) => p.id === w.projectId) })))
    .filter((x) => !x.p?.auto)
  const wsItem =
    (group: string) =>
    ({ h, w, p }: (typeof wss)[number]) => ({
      id: `${group}${key(h.name, w.id)}`,
      group,
      label: `${p?.name ?? '?'} › ${wsLabel(w)}`,
      title: wsLabel(w),
      context: [p?.name ?? '?', w.branch, h.name].filter(Boolean).join(' · '),
      keywords: `${h.name} ${w.name} ${w.branch ?? ''}`,
      run: () => pickWs(h.name, w.id),
      glyph: (
        <MarkGlyph
          {...marked(
            marksOf([{ host: h.name, sessions: h.sessions.filter((s) => s.workspace.id === w.id) }], shelf().chatPins),
          )}
        />
      ),
    })
  const found = find(q, undefined, shelf().chatPins),
    now = Date.now()
  return [
    ...(q.startsWith('/') || q.startsWith('~')
      ? [
          {
            id: 'addAt',
            group: t('pal.actions'),
            label: t('pal.addAt', { path: q, host: curHost }),
            keywords: '',
            run: () => addProject(curHost, q),
          },
        ]
      : []),
    ...prefs()
      .recent.flatMap((k) => wss.filter((x) => key(x.h.name, x.w.id) === k))
      .map(wsItem(t('pal.recent'))),
    // find's order: best match, then most recent.
    ...found.flatMap((x) =>
      x.session
        ? [
            {
              id: `c${x.key}`,
              group: t('pal.chats'),
              label: hitPath(x),
              title: x.session.title,
              context: `${x.project.name} / ${wsLabel(x.ws)} · ${x.host.name}`,
              aside: agentName(x.session.agent),
              asideSub: ago(now - x.at),
              glyph: (
                <MarkGlyph
                  m={x.mark}
                  released={x.session.status === 'released'}
                  ask={x.ask}
                />
              ),
              cls: `st-${x.session.status}`,
              keywords: `${x.host.name} ${x.ws.name} ${x.ws.branch ?? ''} ${x.session.id} ${x.session.agent}`,
              run: (
                (s) => () =>
                  pickChat(x.host.name, s)
              )(x.session),
            },
          ]
        : [],
    ),
    ...found
      .filter((x) => !x.session && !x.ws.archivedAt)
      .map((x) => ({
        id: `${t('pal.workspaces')}${x.key}`,
        group: t('pal.workspaces'),
        label: hitPath(x),
        title: wsLabel(x.ws),
        context: [x.project.name, x.ws.branch, x.host.name].filter(Boolean).join(' · '),
        ...(x.at ? { aside: ago(now - x.at) } : {}),
        glyph: (
          <MarkGlyph
            m={x.mark}
            n={x.unread}
            ask={x.ask}
          />
        ),
        keywords: `${x.host.name} ${x.ws.name}`,
        run: () => pickWs(x.host.name, x.ws.id),
      })),
    ...msgs,
    // Open PRs: one in this workspace's stack switches here, one some workspace has opens it, else a new one.
    ...state.hosts.flatMap((h) =>
      (h.connected ? h.projects : []).flatMap((p) =>
        prsOf(h.name, p.id)
          .filter((x) => x.state === 'open')
          .map((x) => {
            const w = holderOf(x, p.id, h.workspaces)
            const sw = !w && wsRow?.host.name === h.name && curStack?.includes(x)
            return {
              id: `pr${h.name}/${p.id}#${x.number}`,
              group: t('pal.prs'),
              label: `#${x.number} ${x.title}`,
              title: `#${x.number} ${x.title}`,
              context: `${p.name} · ${x.head} · ${w ? t('pal.prOpen', { name: wsLabel(w) }) : sw ? t('pal.prSwitch') : t('pal.prCreate')}`,
              glyph: (
                <span
                  className={`dot ${prRole(x)}`}
                  role="img"
                  aria-label={prWords(x)}
                  title={prWords(x)}
                />
              ),
              keywords: `${h.name} ${p.name} ${x.head} ${x.author} pr`,
              run: () =>
                w
                  ? pickWs(h.name, w.id)
                  : sw
                    ? run(switchPr(h, wsRow!.ws, x))
                    : run(createWs(h.name, p, { mode: 'worktree', pr: x.number })),
            }
          }),
      ),
    ),
    ...cmds
      .filter((c) => !c.off && c.id !== 'palette' && (c.id !== 'labs' || labsTyped(q)))
      .map((c) => ({
        id: c.id,
        group: t('pal.actions'),
        label: c.label,
        kbd: kbd(c.key) ?? c.bare,
        keywords: c.keywords,
        run: c.run,
      })),
    ...state.hosts.flatMap((h) =>
      hostProjects(h)
        .flatMap((p) => [
          ...(canAddWs(h, p) && h.connected
            ? [
                {
                  id: `nw${h.name}/${p.id}`,
                  label: t('pal.newWsIn', { name: p.name }),
                  hint: h.name,
                  run: () => newWsIn(h.name, p),
                },
              ]
            : []),
          {
            id: `ps${h.name}/${p.id}`,
            label: t('pal.projectSettings', { name: p.name }),
            hint: h.name,
            run: () => projectSettings(h.name, p.id),
          },
        ])
        .map((x) => ({ ...x, group: t('pal.projects'), keywords: h.name })),
    ),
    ...state.hosts.flatMap((h) =>
      [
        ...(h.connected
          ? [{ id: `ap${h.name}`, label: t('pal.addProjectOn', { host: h.name }), run: () => addProject(h.name) }]
          : []),
        {
          id: `hs${h.name}`,
          label: t('pal.hostSettings', { host: h.name }),
          run: () => settings('host', { host: h.name }),
        },
        // a paired device: no browser through a host, no login in a terminal
        ...(h.connected && h.name !== 'local' && !isRemote
          ? [{ id: `hb${h.name}`, label: t('pal.hostBrowser', { host: h.name }), run: () => hostBrowser(h.name) }]
          : []),
        ...(h.connected && !isRemote
          ? loginsOf(h, peekStatus(h.name)).map(({ a, device }) => ({
              id: `${device ? 'ld' : 'li'}${h.name}${a}`,
              label: device
                ? t('pal.loginDevice', { agent: loginName(a), host: h.name })
                : t('pal.login', { agent: loginName(a), host: h.name }),
              run: () => login(h.name, a, device),
            }))
          : []),
      ].map((x) => ({ ...x, group: t('pal.hosts') })),
    ),
  ]
}
