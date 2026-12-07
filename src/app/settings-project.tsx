/** @jsxImportSource react */
// Settings › a project's copy on a host, in tabs (SUBS): Overview holds its trust and its removal, Git, Scripts and Chats
// its layer's settings (LocalForm, one draft for every tab: it stays mounted while they switch); the trust icon the
// sidebar shows. A copy with an origin edits its repository's layer (dock.json's repos, every host's) unless "on this
// host only" picks its local layer; one without edits the local layer alone. Its Factory tab is the host's Factory page
// on this copy, its project column that layer.
import { useContext, useEffect, useRef, useState } from 'react'

import { FACTORY_SETTINGS } from '../client/factory-keys.ts'
import { projectInherit, restartText, TRUST_LOOK } from '../client/look.ts'
import { lacking } from '../client/rules-edit.ts'
import { readHost } from '../client/scope.ts'
import { spawnUnder } from '../client/spawn.ts'
import { msg, state, removeProjectText, notifyError } from '../client/store.ts'
import { tasksUnder } from '../client/tasks.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  type DockSettings,
  type Project,
  type ProjectSettings,
  type SettingsView,
  type TrustMode,
  isKind,
  repoKey,
  DEFAULT_REMOTE,
} from '../protocol.ts'
import { lab } from './models.tsx'
import { FactoryPage } from './settings-host-factory.tsx'
import { useLoad, useSave, Sec, Mark, Err, Loading, Row, Ctx } from './settings-kit.tsx'
import { LocalForm } from './settings-project-form.tsx'
import { SpawnSec } from './settings-spawn.tsx'
import { TasksSec } from './settings-tasks.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { Confirm, ConfirmDialog, IconButton, Switch } from './ui/ui.tsx'

const TRUST_ICON: Record<Exclude<Project['trustColor'], 'grey'>, IconName> = {
  green: 'shieldCheck',
  yellow: 'shieldAlert',
  red: 'shieldOff',
}

// The project file's trust as a shield in its look.ts role; open: a button to the project's settings. grey (no file):
// an empty slot that keeps names aligned.
export function TrustIcon({ p, open }: { p: Project; open?: () => void }) {
  if (p.trustColor === 'grey') return <span className="trust" />
  const label = t('trust.label', { tip: t(`trust.${p.trustColor}`), mode: t(`trust.mode.${p.trustMode}`) })
  const cls = `trust ${TRUST_LOOK[p.trustColor].role}`,
    icon = TRUST_ICON[p.trustColor]
  return open ? (
    <IconButton
      icon={icon}
      label={t('trust.open', { label })}
      className={cls}
      onClick={(e) => (e.stopPropagation(), open())}
    />
  ) : (
    <span
      className={cls}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon name={icon} />
    </span>
  )
}

// A project page's tabs in their order, each with its sections' ids: a deep link's sec opens the tab that holds it.
export const SUBS = {
  overview: ['trust', 'workspaces', 'danger'],
  git: ['remote', 'baseBranch', 'branchPrefix', 'autoArchive', 'deleteBranch', 'pushUpstream', 'files'],
  scripts: ['scripts', 'teardown', 'runMode', 'runScripts', 'variables'],
  chats: [
    'prompt',
    'plan',
    'style',
    'layout',
    'subchats',
    'feed',
    'artifactCopy',
    'artifactDir',
    'commentWake',
    'views',
    'spawn',
    'tasks',
  ],
  factory: [
    'factory-line',
    'factory-classes',
    'factory-queue',
    'factory-merge',
    'factory-decide',
    'factory-code',
    'factory-review',
    'factory-roles',
  ],
} as const
export type Sub = keyof typeof SUBS
// Factory only with its lab on.
export const subOf = (sec?: string): Sub =>
  (Object.keys(SUBS) as Sub[]).find(
    (k) => (k !== 'factory' || lab('factory')) && (SUBS[k] as readonly string[]).includes(sec ?? ''),
  ) ?? 'overview'

// The keys each tab edits: the copy's local layer setting one opens that tab on "On <host> only".
const SUB_KEYS: Partial<Record<Sub, (keyof ProjectSettings)[]>> = {
  git: ['branchPrefix', 'baseBranch', 'autoArchiveOnMerge', 'deleteBranchOnArchive', 'pushUpstream', 'files'],
  scripts: ['scripts', 'env'],
  chats: [
    'prompt',
    'plan',
    'style',
    'layout',
    'subchats',
    'feed',
    'artifactCopy',
    'artifactDir',
    'commentWake',
    'views',
    'spawn',
    'tasks',
  ],
  factory: [...FACTORY_SETTINGS],
}

const TRUST_ORDER: TrustMode[] = ['ask', 'trusted', 'unsafe']
const FILE = {
  duckdock: '.duckdock/settings.toml',
  conductor: '.conductor/settings.toml',
  'conductor.json': 'conductor.json',
}
const TRUST = { none: '', trusted: 'ok', changed: 'err', untrusted: 'warn' } as const

// The copy's git remote (project.setRemote): saved at once, this host's alone, whatever layer the page edits.
// remotes: the copy's (project.branches).
// reload: settings.get again, for its originChanged after a switch to another repository.
function RemoteRow({
  client,
  host,
  copy,
  p,
  remotes,
  reload,
}: {
  client: Client
  host: string
  copy: string
  p: Project
  remotes?: string[]
  reload: () => Promise<void>
}) {
  const s = useSave()
  const cur = p.remote ?? DEFAULT_REMOTE
  const names = [...new Set([cur, ...(remotes ?? [])])]
  return (
    <Sec
      id="remote"
      title={
        <>
          {t('settings.project.remote')} <span className="src host">{t('settings.project.remoteOnly', { copy })}</span>
          <Mark s={s} />
        </>
      }
      className="text-row remote"
    >
      <select
        className="mono"
        aria-label={t('settings.project.remote')}
        value={cur}
        disabled={s.busy}
        onChange={(e) =>
          s.go(() => client.call(host, 'project.setRemote', { project: p.id, remote: e.target.value }).then(reload))
        }
      >
        {names.map((n) => (
          <option
            key={n}
            value={n}
          >
            {n}
          </option>
        ))}
      </select>
      <small className="dim">{t('settings.project.remoteHint')}</small>
      <Err e={s.err} />
    </Sec>
  )
}

export function ProjectPage({
  sub,
  client,
  host,
  copy = host,
  p,
  workspaces,
  removed,
  toEnv,
  toChats,
  dock,
  layer,
  locked,
}: {
  client: Client
  host: string
  copy?: string // its name among its project's copies (two on one host: with the path)
  p: Project
  workspaces: number
  removed: () => void
  toEnv: () => void
  toChats: () => void
  sub: Sub
  dock?: (patch: unknown) => Promise<unknown> // a merge patch into the app layer (Settings' saveDock)
  layer?: DockSettings // dock.json, whose repos entry the repository's layer shows (not the host's copy)
  locked?: boolean // dock.json does not parse: the repository's layer is not edited (the copy's own settings are)
}) {
  const h = state.hosts.find((x) => x.name === host),
    up = !!h?.connected
  // Off the line the page keeps what it loaded, disabled; a read on the return replaces it.
  // A failed read keeps it too, its error beside it (late).
  const kept = useRef<SettingsView>(undefined)
  const [got, failed, reload] = useLoad(
    () =>
      readHost(client.call, host, 'settings', { project: p.id }).then(
        (x) => ({ v: (kept.current = x), late: '' }),
        (e) => {
          if (kept.current) return { v: kept.current, late: msg(e) }
          throw e
        },
      ),
    [host, p.id, p.trustColor, p.trustMode, up],
    [host, p.id],
  )
  const v = got?.v,
    err = failed || (got?.late ?? '')
  // The Git page's choices: the copy's remotes and its remote's branches, as last fetched.
  const [br] = useLoad(
    () => (sub === 'git' && p.git ? client.call(host, 'project.branches', { project: p.id }) : Promise.resolve(null)),
    [host, p.id, sub, p.remote, up],
    [host, p.id, sub, p.remote],
  )
  const mode = useSave()
  const file = useSave()
  const local = useSave()
  const [ask, setAsk] = useState<'trusted' | 'remove' | 'restart' | null>(null)
  const [gen, setGen] = useState(0) // bumped by Discard: the local form starts over
  // The repository's layer, when the copy has a network origin; here: "on this host only", its local layer, by default
  // where that layer sets a key of the open tab, till the human picks (chose).
  const repo = dock ? repoKey(p.approvedOrigin) : null // the approved repository's layer, not an agent's set-url
  const [here, setHere] = useState<boolean>(),
    chose = useRef(false)
  const auto = !!(SUB_KEYS[sub] ?? []).some((k) => v?.local?.[k] !== undefined)
  const onHost = !repo || (here ?? auto)
  const setMode = (m: TrustMode) => (
    setAsk(null),
    mode.go(() => client.call(host, 'project.setTrust', { project: p.id, mode: m }))
  )
  const tr = v?.trust
  // A view built now in the project's own folder workspace (its main checkout), else its first worktree; a toast says how it went.
  const buildIn = h?.workspaces
    .filter((w) => w.projectId === p.id && !w.archivedAt)
    .sort((a, b) => Number(b.mode === 'folder') - Number(a.mode === 'folder'))[0]
  // A tab of that workspace in place of Settings, the draft guarded as on leaving the page.
  const c = useContext(Ctx),
    ctx = useRef(c)
  const save = (patch: unknown, done: () => void) =>
    local.go(() =>
      (onHost ? client.call(host, 'settings.setLocal', { project: p.id, patch }) : dock!({ repos: { [repo!]: patch } }))
        .then(reload)
        .then(done),
    )
  ctx.current = c
  // A tab opened before the human picks follows its own default. Not Overview (it edits no layer), and not over a draft,
  // which keeps its layer on every tab.
  useEffect(() => {
    if (v && SUB_KEYS[sub] && !chose.current && !ctx.current.dirty) setHere(auto)
  }, [sub, !!v])
  const pick = (h: boolean) => ctx.current.guard(() => ((chose.current = true), setHere(h)))
  // The copy's opt-in to its repository's layer (settings.useRepo): the Overview's switch, the held banner's button.
  const opt = useSave(),
    optIn = (on: boolean) => opt.go(() => client.call(host, 'settings.useRepo', { project: p.id, on }).then(reload)),
    canOpt = repo && v && p.trustMode !== 'unsafe'
  // The copy's origin moved off the one approved (an agent's set-url, say): held till the human confirms the new one.
  const ok = useSave()
  const moved = v?.originChanged,
    shown = moved?.now
  const held = moved ? (
    <div className="banner warn">
      <span className="grow">{t('settings.repo.originChanged', { was: moved.was, now: moved.now ?? '—' })}</span>
      {shown && (
        <button
          type="button"
          className="sm"
          disabled={!up || ok.busy}
          onClick={() =>
            ok.go(() =>
              client
                .call(host, 'settings.approveOrigin', { project: p.id, now: shown })
                .catch((e: unknown) => {
                  if (isKind(e, 'stale')) void reload() // it moved again: the banner shows the origin as it is now
                  throw e
                })
                .then(reload),
            )
          }
        >
          {t('settings.repo.originConfirm', { now: shown })}
        </button>
      )}
      <Mark s={ok} />
      <Err e={ok.err} />
    </div>
  ) : (
    v?.repoHeld && (
      <div className="banner warn">
        <span className="grow">{t('settings.repo.held', { host })}</span>
        {canOpt && (
          <button
            type="button"
            className="sm"
            disabled={!up || opt.busy}
            onClick={() => optIn(true)}
          >
            {t('settings.repo.useHere', { host })}
          </button>
        )}
      </div>
    )
  )
  // The repo env's variables whose secret this host lacks: left out here.
  const lack = v?.repoMissing
  const lackVars = lacking(v?.repo?.env, lack),
    lackShared = lacking(v?.app?.env, v?.sharedMissing)
  // its end hostd's to say (useViewEnds)
  const buildView = (name: string) =>
    buildIn && void client.call(host, 'view.run', { workspace: buildIn.id, name }).catch(notifyError)
  // Git, Scripts and Chats: what this build's hostd sends and the layer's own values; a hostd before 0.9.0 sends no text fields.
  const formTab = sub === 'git' || sub === 'scripts' || sub === 'chats',
    under = v?.under?.local.scripts && v.under,
    old = !!v && !under,
    ready = !!under && (onHost || !!layer)
  const restart = useSave()
  const trees = h?.workspaces.some((w) => w.projectId === p.id && w.mode === 'worktree')
  const remote = sub === 'git' && p.git && (
    <RemoteRow
      client={client}
      host={host}
      copy={copy}
      p={p}
      remotes={br?.remotes}
      reload={reload}
    />
  )
  return (
    <>
      {up && (
        <Err
          e={err}
          retry={reload}
        />
      )}
      {formTab && up && old && (
        <div className="banner warn">
          <span className="grow">{t('settings.repo.oldHostd', { host })}</span>
          <Mark s={restart} />
          <button
            type="button"
            className="sm"
            disabled={restart.busy}
            onClick={() => setAsk('restart')}
          >
            {t('confirm.restartBtn')}
          </button>
        </div>
      )}
      <Err e={restart.err} />
      {ask === 'restart' && h && (
        <ConfirmDialog
          text={restartText(h)}
          label={t('confirm.restartBtn')}
          off={!up}
          act={() => restart.go(() => client.call(host, 'host.shutdown', { force: true }))}
          close={() => setAsk(null)}
        />
      )}
      {ask === 'trusted' && (
        <ConfirmDialog
          text={t('confirm.trusted', { name: p.name })}
          label={t('trust.mode.trusted')}
          danger={false}
          off={!up}
          act={() => setMode('trusted')}
          close={() => setAsk(null)}
        />
      )}
      {ask === 'remove' && (
        <ConfirmDialog
          text={removeProjectText(p.name, workspaces)}
          off={!up}
          close={() => setAsk(null)}
          act={() =>
            mode.go(() => client.call(host, 'project.remove', { id: p.id, force: true })).then((ok) => ok && removed())
          }
        />
      )}
      {held}
      <Err e={opt.err} />
      {repo && sub === 'scripts' && !!lackVars.length && (
        <div className="banner warn">
          {t('settings.repo.secretMissing', { names: lack!.join(', '), vars: lackVars.join(', '), host })}
        </div>
      )}
      {sub === 'scripts' && !!lackShared.length && (
        <div className="banner warn">
          {t('settings.repo.secretMissing', {
            names: v!.sharedMissing!.join(', '),
            vars: lackShared.join(', '),
            host,
          })}
        </div>
      )}
      {sub === 'overview' && v?.error && <div className="banner err">{v.error}</div>}
      {repo && sub !== 'overview' && (
        <Row
          id="layer"
          title={t('settings.repo.layer')}
        >
          <Seg
            name="layer"
            value={onHost ? 'here' : ''}
            onChange={(x) => pick(x === 'here')}
            options={[
              { value: '', label: t('settings.repo.layerAll') },
              { value: 'here', label: t('settings.repo.layerHere', { host: copy }) },
            ]}
          />
        </Row>
      )}
      {/* the copy's own: dock.json's lock is not over it */}
      {remote && (
        <fieldset
          className={`host-page p-fields${v && ready ? ' p-remote' : ''}`}
          disabled={!up}
        >
          <section className="card">{remote}</section>
        </fieldset>
      )}
      <fieldset
        className="host-page p-fields"
        disabled={!up || (!onHost && locked && sub !== 'overview')}
      >
        {sub === 'overview' && (
          <Sec
            id="trust"
            title={t('settings.sec.trust')}
            head={
              <>
                <span className="grow" />
                <Mark s={mode} />
              </>
            }
          >
            <div className="modes">
              {TRUST_ORDER.map((m) => (
                <label
                  key={m}
                  className={`mode${p.trustMode === m ? ' on' : ''}`}
                >
                  <input
                    type="radio"
                    name="mode"
                    value={m}
                    checked={p.trustMode === m}
                    disabled={mode.busy}
                    onChange={() => (m === 'trusted' ? setAsk('trusted') : setMode(m))}
                  />
                  <b>{t(`trust.mode.${m}`)}</b> <span className="dim">{t(`settings.project.${m}`)}</span>
                </label>
              ))}
            </div>
            <Err e={mode.err} />
            {canOpt && (
              <Row
                id="useRepo"
                title={t('settings.repo.use', { host })}
                desc={t('settings.repo.useHint')}
                mark={<Mark s={opt} />}
              >
                <Switch
                  name="useRepo"
                  aria-label={t('settings.repo.use', { host })}
                  checked={!!v.useRepo}
                  disabled={opt.busy}
                  onChange={(e) => optIn(e.target.checked)}
                />
              </Row>
            )}
            {v && (
              <>
                <div className="row-actions trust-file">
                  <b>{t('settings.project.file')}</b>
                  <span className="dim mono small">{v.source ? FILE[v.source] : t('settings.project.none')}</span>
                  {tr && <span className={`badge ${TRUST[tr.state]}`}>{t(`settings.project.state.${tr.state}`)}</span>}
                  <span className="grow" />
                  <Mark s={file} />
                  {p.trustMode === 'ask' && tr?.hash && tr.state !== 'trusted' && (
                    <button
                      className="sm primary"
                      disabled={file.busy || !!v.error}
                      title={t('settings.project.approveTip')}
                      onClick={() =>
                        file.go(() =>
                          client.call(host, 'settings.trust', { project: p.id, hash: tr.hash! }).finally(reload),
                        )
                      }
                    >
                      {t('settings.project.approve')}
                    </button>
                  )}
                  {p.trustMode === 'ask' && tr?.state === 'trusted' && (
                    <Confirm
                      label={t('settings.project.revoke')}
                      act={() => file.go(() => client.call(host, 'settings.untrust', { project: p.id }).then(reload))}
                    />
                  )}
                </div>
                {tr?.hash && (
                  <div className="dim small mono hash">
                    {t('settings.hash')} {tr.hash}
                  </div>
                )}
                <Err e={file.err} />
                {v.warning && <div className="banner warn">{v.warning}</div>}
                {p.trustMode === 'unsafe' && v.fileText !== undefined && (
                  <div className="banner err">{t('settings.project.unsafeIgnored')}</div>
                )}
                {v.fileText !== undefined ? (
                  <pre className="log">{v.fileText}</pre>
                ) : (
                  <div className="dim">{t('settings.project.noFile')}</div>
                )}
              </>
            )}
          </Sec>
        )}
        <Loading on={formTab && up && !err && !old && !ready} />
        {formTab && !up && !ready && <div className="dim small">{t('settings.repo.noData', { host })}</div>}
        {v && under && ready && (
          <LocalForm
            key={`${gen}${onHost}`}
            sub={sub}
            cur={(onHost ? v.local : layer?.repos?.[repo!]) ?? {}}
            from={v.from}
            note={t(onHost ? 'settings.project.localNote' : 'settings.repo.layerNote')}
            off={up ? undefined : t('settings.repo.offline', { host })}
            s={local}
            host={host}
            toEnv={toEnv}
            discard={() => setGen(gen + 1)}
            effective={v.effective}
            under={under}
            layer={onHost ? 'local' : 'repo'}
            origin={!!repoKey(p.approvedOrigin)}
            copy={copy}
            feedLabsOff={!lab('board')}
            toChats={toChats}
            git={p.git}
            branches={br?.remote}
            build={buildIn && ((name) => buildView(name))}
            save={save}
          />
        )}
        {sub === 'chats' && v && ready && (
          <SpawnSec
            key={`spawn${onHost}`}
            call={client.call}
            host={host}
            project={p.id}
            inherit={projectInherit(onHost, !!repoKey(p.approvedOrigin))}
            own={(onHost ? v.local : layer?.repos?.[repo!])?.spawn}
            under={spawnUnder([v.app?.spawn, v.host.spawn, onHost && !v.repoHeld ? v.repo?.spawn : undefined])}
            write={(patch) =>
              (onHost
                ? client.call(host, 'settings.setLocal', { project: p.id, patch: patch as object })
                : dock!({ repos: { [repo!]: patch } })
              ).then(reload)
            }
            off={!up}
          />
        )}
        {sub === 'chats' && (lab('tasks') || lab('factory')) && v && ready && (
          <TasksSec
            key={`tasks${onHost}`}
            call={client.call}
            host={host}
            project={p.id}
            own={(onHost ? v.local : layer?.repos?.[repo!])?.tasks}
            under={tasksUnder([
              v.app?.tasks,
              v.host.tasks,
              onHost && !v.repoHeld ? v.repo?.tasks : undefined,
              onHost && p.trustMode !== 'unsafe' && v.trust?.state === 'trusted' ? v.file?.tasks : undefined,
            ])}
            write={(patch) =>
              (onHost
                ? client.call(host, 'settings.setLocal', { project: p.id, patch: patch as object })
                : dock!({ repos: { [repo!]: patch } })
              ).then(reload)
            }
            off={!up}
          />
        )}
        {sub === 'factory' && lab('factory') && h && (
          <FactoryPage
            key={`${onHost}${!!v?.useRepo}`}
            client={client}
            h={h}
            init={p.id}
            copy={{ key: repo, label: copy, repo: onHost ? undefined : (x) => dock!({ repos: { [repo!]: x } }) }}
            dock={layer}
          />
        )}
        {sub === 'overview' && (
          <>
            <section className="card">
              <Row
                id="workspaces"
                title={t('settings.project.workspaces')}
                desc={t('settings.project.on', { copy })}
              >
                <span className="mono">{workspaces}</span>
              </Row>
            </section>
            <Sec
              id="danger"
              title={t('settings.danger')}
              className="danger-zone"
            >
              <Row
                id="removeProject"
                title={t('settings.project.removeFrom', { project: p.name, copy })}
                desc={[
                  workspaces && tn('settings.project.removeHintWs', workspaces),
                  trees && t('settings.project.removeHintTrees'),
                  t('settings.project.removeHint'),
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <button
                  className="danger sm"
                  onClick={() => setAsk('remove')}
                >
                  {t('settings.project.remove')}
                </button>
              </Row>
            </Sec>
          </>
        )}
      </fieldset>
    </>
  )
}
