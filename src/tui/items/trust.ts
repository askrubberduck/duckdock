import { foremanTab } from '../../client/factory/foreman-settings.ts'
import { layerWord } from '../../client/factory/keys.ts'
import { projectInherit } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { spawnUnder } from '../../client/spawn.ts'
import { tasksUnder } from '../../client/tasks.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  ARTIFACT_COPY,
  ARTIFACT_DIR,
  BOX_NETS,
  COMMENT_WAKE,
  LAYOUTS,
  layoutOf,
  type Params,
  type TrustMode,
  type ProjectId,
  repoKey,
  TRUST_MODES,
} from '../../protocol.ts'
import { type ProjectTrust } from '../hooks/use-trust.ts'
import { findProject } from '../nav.ts'
import { foremanItems } from './foreman.ts'
import { grouped, type Run, type SetPop, type Item } from './pop.ts'
import { spawnItems } from './spawn.ts'
import { taskItems } from './tasks.ts'

// The project popup's rows, by group: trust, the three modes (trusted and unsafe ask a y first), then approving the exact
// file; layout (this copy's own setting, settings.setLocal; default: by git), the picked one ✓ with the layer the layout
// in effect comes from; launch, the bounds of its chats' subchats (spawnItems), then the task matrix; with the Labs'
// factory (factory), who takes the line's decisions and its limits (foremanItems); with the Labs'
// artifacts (arts), the Claude Doc copy (enter: as below, on, off) and its folder (the app or the settings file edits it).
export function trustItems(
  {
    host,
    project,
    trustV,
    now,
    arts,
    factory,
    past,
    boxes,
  }: {
    host: string
    project: ProjectId
    trustV: ProjectTrust['trustV']
    now: number
    arts?: boolean
    factory?: boolean
    past?: ProjectTrust['past']
    boxes?: boolean // the containers' beta: whether its commands may go to the pool
  },
  {
    call,
    run,
    setPop,
    loadTrust,
  }: { call: Client['call']; run: Run; setPop: SetPop; loadTrust: ProjectTrust['loadTrust'] },
): Item[] {
  const p = findProject(host, project)
  if (!p) return []
  const tr = trustV?.trust
  const trusted = p.trustMode !== 'unsafe' && tr?.state === 'trusted'
  const setMode = (m: TrustMode) => () => call(host, 'project.setTrust', { project, mode: m })
  // Reload after: a refusal (file changed since shown) must show the current file, not the stale hash.
  const ask = (text: string, act: () => Promise<unknown>) =>
    setPop({ k: 'choose', text, at: now, opts: { y: () => act().finally(() => loadTrust(host, project)) } })
  const go: Record<TrustMode, () => unknown> = {
    trusted: () => p.trustMode !== 'trusted' && ask(t('confirm.trusted', { name: p.name }), setMode('trusted')),
    ask: () => run(setMode('ask')().then(() => loadTrust(host, project))),
    unsafe: () => p.trustMode !== 'unsafe' && ask(t('tui.setUnsafe', { name: p.name }), setMode('unsafe')),
  }
  const approve = () => {
    if (p.trustMode !== 'ask' || !tr?.hash || tr.state === 'trusted' || trustV?.error)
      return void notify(t('tui.nothingToApprove'))
    ask(t('tui.approveFile', { name: p.name, hash: tr.hash.slice(0, 12) }), () =>
      call(host, 'settings.trust', { project, hash: tr.hash! }),
    )
  }
  const from = layerWord(trustV?.from?.layout ?? 'default', host)
  const write = (patch: Params<'settings.setLocal'>['patch']) =>
    call(host, 'settings.setLocal', { project, patch }).then(() => loadTrust(host, project))
  const local = (patch: Params<'settings.setLocal'>['patch']) => () => run(write(patch))
  const copy = trustV?.local?.artifactCopy
  const pool = trustV?.local?.pool
  const net = trustV?.local?.sandbox?.network,
    { network: openNet, sites = [] } = trustV?.effective.sandbox ?? {}
  const wake = trustV?.local?.commentWake
  const wakeWord = (w: 'always' | 'idle' | undefined) =>
    t(
      w === undefined
        ? 'settings.project.inherit'
        : w === 'idle'
          ? 'settings.project.wakeIdle'
          : 'settings.project.wakeAlways',
    )
  const artRows: Item[] = arts
    ? [
        {
          left: `${t('settings.project.artifactCopy')}: ${t(copy === undefined ? 'settings.project.inherit' : copy ? 'tui.on' : 'tui.off')}`,
          right: t((trustV?.effective.artifactCopy ?? ARTIFACT_COPY) ? 'tui.on' : 'tui.off'),
          run: local({ artifactCopy: copy === undefined ? true : copy ? false : null }),
        },
        {
          left: `${t('settings.project.artifactDir')}: ${trustV?.effective.artifactDir ?? ARTIFACT_DIR}`,
          right: '',
          run: () => notify(t('settings.project.artifactDirHint')),
        },
        // enter: as below, always, when free
        {
          left: `${t('settings.project.commentWake')}: ${wakeWord(wake)}`,
          right: wakeWord(trustV?.effective.commentWake ?? COMMENT_WAKE),
          run: local({ commentWake: wake === undefined ? 'always' : wake === 'always' ? 'idle' : null }),
        },
      ]
    : []
  return grouped([
    [
      t('settings.sec.trust'),
      [
        ...TRUST_MODES.map((m) => ({
          left: t(`trust.mode.${m}`),
          right: m === p.trustMode ? '✓' : '',
          run: go[m],
        })),
        {
          left: t('tui.k.approve'),
          right: tr ? `${t(`settings.project.state.${tr.state}`)}${tr.hash ? ` · ${tr.hash.slice(0, 12)}` : ''}` : '',
          run: approve,
        },
      ],
    ],
    [
      t('menu.layout'),
      [null, ...LAYOUTS].map((l) => ({
        left: l ? t(`layout.${l}`) : t('settings.project.layoutDefault', { layout: t(`layout.${layoutOf(p.git)}`) }),
        right: trustV && (trustV.local?.layout ?? null) === l ? `✓ ${from}` : '',
        run: local({ layout: l }),
      })),
    ],
    [
      t('tui.group.launch'),
      [
        ...spawnItems(
          {
            label: p.name,
            host,
            project,
            inherit: projectInherit(true, !!repoKey(p?.approvedOrigin ?? null)),
            own: trustV?.local?.spawn,
            under: spawnUnder([
              trustV?.app?.spawn,
              trustV?.host.spawn,
              trustV?.repoHeld ? undefined : trustV?.repo?.spawn,
            ]),
          },
          { write, run, setPop },
        ),
        ...taskItems(
          {
            label: p.name,
            host,
            project,
            own: trustV?.local?.tasks,
            under: tasksUnder([
              trustV?.app?.tasks,
              trustV?.host.tasks,
              trustV?.repoHeld ? undefined : trustV?.repo?.tasks,
              trusted ? trustV?.file?.tasks : undefined,
            ]),
          },
          { write, run, setPop },
        ),
      ],
    ],
    [
      t('settings.repo.factory'),
      factory && trustV
        ? foremanItems(foremanTab(trustV, { layer: 'local', own: trustV.local, trusted }), past, {
            copy: host,
            write,
            run,
            setPop,
          })
        : [],
    ],
    [t('settings.page.artifacts'), artRows],
    [
      t('settings.page.boxes'),
      boxes
        ? [
            {
              left: `${t('box.pool')}: ${t(pool === undefined ? 'settings.project.inherit' : pool ? 'tui.on' : 'tui.off')}`,
              right: t(trustV?.effective.pool === false ? 'tui.off' : 'tui.on'),
              run: local({ pool: pool === undefined ? false : pool ? null : true }),
            },
            {
              left: `${t('settings.project.boxNet')}: ${net ? t(`settings.project.boxNet.${net}`) : t('settings.project.inherit')}`,
              right: openNet ? t(`settings.project.boxNet.${openNet}`) : '',
              run: local({ sandbox: { network: net ? (BOX_NETS[BOX_NETS.indexOf(net) + 1] ?? null) : BOX_NETS[0] } }),
            },
            {
              left: t('settings.project.boxSites'),
              right: sites.join(', '),
              run: () =>
                setPop((m) => ({
                  k: 'rename',
                  text: t('settings.project.boxSitesHint'),
                  q: sites.join(', '),
                  up: m ?? undefined,
                  save: (v) => {
                    const l = v.split(/[\s,]+/).filter(Boolean)
                    return write({ sandbox: { sites: l.length ? l : null } })
                  },
                })),
            },
          ]
        : [],
    ],
  ])
}
