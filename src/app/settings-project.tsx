/** @jsxImportSource react */
// Settings › a project: its trust, its local overrides (LocalForm) and its page; the trust icon the sidebar shows.
import { useContext, useEffect, useRef, useState } from 'react'

import { TRUST_LOOK } from '../client/look.ts'
import { notify, notifyAct, state, msg, removeProjectText } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { lastLine } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import {
  type EffectiveSettings,
  type Project,
  type ProjectSettings,
  type TrustMode,
  STYLES,
  type Style,
} from '../protocol.ts'
import { links } from './markdown.tsx'
import { lab } from './models.tsx'
import { viewDraft, facOf, factoryNext, viewsNext, viewsBad, FactorySec, ViewsSec } from './settings-factory.tsx'
import {
  useLoad,
  useSave,
  Sec,
  Mark,
  Err,
  Field,
  type Save,
  rowsOf,
  objOf,
  patch,
  KV,
  empty,
  Dirty,
  Ctx,
} from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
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

const MODES: TrustMode[] = ['ask', 'trusted', 'unsafe']

const TRUST = { none: '', trusted: 'ok', changed: 'err', untrusted: 'warn' } as const

// The local overrides as four of the page's sections (one draft): scripts, variables, factory, advanced (with the effective result).
export function LocalForm({
  cur,
  save,
  discard,
  s: sv,
  host,
  toEnv,
  effective,
  fileFactory,
  build,
}: {
  cur: ProjectSettings
  save: (patch: unknown) => void
  discard: () => void
  s: Save
  host: string
  toEnv: () => void
  effective: unknown
  fileFactory: boolean
  build?: (name: string) => void
}) {
  const [env, setEnv] = useState(rowsOf(cur.env))
  const [f, setF] = useState({
    setup: cur.scripts?.setup ?? '',
    teardown: cur.scripts?.teardown ?? '',
    runMode: cur.scripts?.runMode ?? '',
    branchPrefix: cur.branchPrefix ?? '',
    prompt: cur.prompt ?? '',
    files: (cur.files ?? []).join('\n'),
  })
  const [auto, setAuto] = useState(!!cur.autoArchiveOnMerge)
  const [plan, setPlan] = useState(cur.plan === undefined ? '' : cur.plan ? 'on' : 'off')
  const [style, setStyle] = useState<'' | Style>(cur.style ?? '')
  const [run, setRun] = useState(
    Object.entries(cur.scripts?.run ?? {}).map(([name, r]) => ({
      name,
      command: r.command,
      cwd: r.cwd ?? '',
      default: !!r.default,
    })),
  )
  const eff = (effective as EffectiveSettings).factory
  const [views, setViews] = useState(() => Object.entries(cur.views ?? {}).map(([n, v]) => viewDraft(n, v)))
  const fileViews = Object.entries((effective as EffectiveSettings).views ?? {}).filter(([n]) => !cur.views?.[n])
  const [facOn, setFacOn] = useState(!!eff)
  const [fac, setFac] = useState(() => facOf(eff))
  // The line came or went under the page (the file trusted or untrusted, a save that emptied the local table): the
  // switch starts over from the new effective table; the rest of the draft stays.
  const facKey = `${fileFactory}:${!!eff}`,
    facWas = useRef(facKey)
  useEffect(() => {
    if (facWas.current === facKey) return
    facWas.current = facKey
    setFacOn(!!eff)
    setFac(facOf(eff))
  }, [facKey])
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v })
  const editRun = (i: number, p: Partial<(typeof run)[number]>) =>
    setRun(run.map((r, n) => (n === i ? { ...r, ...p } : r)))
  const addedRun = useRef(false) // as KV's added
  const files = f.files
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const next: ProjectSettings = {
    env: objOf(env),
    scripts: {
      setup: f.setup,
      teardown: f.teardown,
      runMode: f.runMode,
      run: Object.fromEntries(
        run
          .filter((r) => r.name.trim())
          .map((r) => [r.name.trim(), { command: r.command, cwd: r.cwd, ...(r.default && { default: true }) }]),
      ),
    },
    branchPrefix: f.branchPrefix,
    prompt: f.prompt,
    ...(files.length && { files }),
    ...(auto && { autoArchiveOnMerge: true }),
    ...(plan && { plan: plan === 'on' }),
    ...(style && { style }),
    factory: factoryNext(cur, eff, facOn, fac),
    views: viewsNext(views),
  }
  const p = patch(cur, next),
    viewErr = lab('views') ? viewsBad(views) : undefined
  return (
    <>
      <Sec
        id="scripts"
        title={t('settings.sec.scripts')}
        note={t('settings.project.localNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sv} />
          </>
        }
      >
        <Field
          label={t('settings.project.setup')}
          value={f.setup}
          set={s('setup')}
          className="mono"
          placeholder={t('settings.project.setupPlaceholder')}
        />
        <Field
          label={t('settings.project.teardown')}
          value={f.teardown}
          set={s('teardown')}
          className="mono"
          placeholder={t('settings.project.teardownPlaceholder')}
        />
        <div className="field">
          <span>{t('settings.project.runMode')}</span>
          {/* "" is concurrent: one option for both, a saved "concurrent" stays until another is picked */}
          <Seg
            value={f.runMode === 'concurrent' ? '' : f.runMode}
            onChange={s('runMode')}
            options={[
              { value: '', label: t('settings.project.runModeDefault') },
              { value: 'nonconcurrent', label: t('settings.project.nonconcurrent') },
            ]}
          />
        </div>
        <div className="field">
          <span>{t('settings.project.runScripts')}</span>
          <div className="kv">
            {run.map((r, i) => (
              <div
                key={i}
                className="kv-row run-row"
              >
                <input
                  className="mono"
                  value={r.name}
                  placeholder={t('common.name')}
                  autoFocus={addedRun.current && i === run.length - 1}
                  onChange={(e) => editRun(i, { name: e.target.value })}
                />
                <input
                  className="mono"
                  value={r.command}
                  placeholder={t('common.command')}
                  onChange={(e) => editRun(i, { command: e.target.value })}
                />
                <input
                  className="mono"
                  value={r.cwd}
                  placeholder={t('settings.project.cwd')}
                  onChange={(e) => editRun(i, { cwd: e.target.value })}
                />
                <label title={t('settings.project.defaultTip')}>
                  <input
                    type="radio"
                    checked={r.default}
                    onChange={() => setRun(run.map((x, n) => ({ ...x, default: n === i })))}
                  />{' '}
                  {t('common.default')}
                </label>
                <IconButton
                  icon="x"
                  className="rm"
                  label={t('common.remove')}
                  onClick={() => setRun(run.filter((_, n) => n !== i))}
                />
              </div>
            ))}
            <button
              className="sm"
              onClick={() => (
                (addedRun.current = true),
                setRun([...run, { name: '', command: '', cwd: '', default: !run.length }])
              )}
            >
              <Icon
                name="plus"
                size={12}
              />{' '}
              {t('settings.project.addScript')}
            </button>
          </div>
        </div>
      </Sec>
      <Sec
        id="variables"
        title={t('settings.sec.variables')}
      >
        <KV
          rows={env}
          set={setEnv}
          err={sv.err}
          at="local.env"
        />
        <small className="dim">
          {t('settings.project.envOverrides')}{' '}
          <button
            type="button"
            className="link"
            onClick={toEnv}
          >
            {t('settings.project.envLink', { host })}
          </button>
        </small>
      </Sec>
      {lab('factory') && (
        <FactorySec
          on={facOn}
          setOn={(on) => (setFacOn(on), on && setFac(facOf(eff)))}
          fac={fac}
          setFac={setFac}
          locked={fileFactory}
        />
      )}
      {lab('views') && !isRemote && (
        <ViewsSec
          views={views}
          set={setViews}
          file={fileViews}
          build={empty(p) ? build : undefined}
        />
      )}
      <Sec
        id="advanced"
        title={t('settings.page.advanced')}
      >
        <Field
          label={t('settings.project.files')}
          area
          value={f.files}
          set={s('files')}
          placeholder={'.env\nconfig/*.local.json'}
          hint={t('settings.project.filesHint')}
        />
        <Field
          label={t('settings.project.branchPrefix')}
          value={f.branchPrefix}
          set={s('branchPrefix')}
          placeholder="duckdock/"
          className="mono"
        />
        <Field
          label={t('common.prompt')}
          area
          value={f.prompt}
          set={s('prompt')}
          placeholder={t('settings.project.promptPlaceholder')}
        />
        <label className="field">
          <span>{t('settings.project.autoArchive')}</span>
          <Switch
            name="autoArchiveOnMerge"
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
          />
          <small className="dim">{t('settings.project.autoArchiveHint')}</small>
        </label>
        <div className="field">
          <span>{t('settings.plan')}</span>
          <Seg
            name="plan"
            value={plan}
            onChange={setPlan}
            options={[
              { value: '', label: t('settings.project.planHost') },
              { value: 'on', label: t('tui.on') },
              { value: 'off', label: t('tui.off') },
            ]}
          />
        </div>
        <div className="field">
          <span>{t('settings.style')}</span>
          <Seg
            name="style"
            value={style}
            onChange={setStyle}
            options={[
              { value: '', label: t('settings.project.planHost') },
              ...STYLES.map((v) => ({
                value: v,
                label: t(`settings.style.${v}`),
                title: t(`settings.style.${v}Hint`),
              })),
            ]}
          />
        </div>
        <details>
          <summary>
            <Chev /> {t('settings.project.effective')}{' '}
            <span className="dim">{t('settings.project.effectiveNote')}</span>
          </summary>
          <pre className="log">{JSON.stringify(effective, null, 2)}</pre>
        </details>
      </Sec>
      <Dirty
        on={!empty(p)}
        s={sv}
        discard={discard}
        save={() => save(p)}
        blocked={viewErr}
      />
    </>
  )
}

export function ProjectPage({
  client,
  host,
  p,
  workspaces,
  removed,
  toEnv,
}: {
  client: Client
  host: string
  p: Project
  workspaces: number
  removed: () => void
  toEnv: () => void
}) {
  const [v, err, reload] = useLoad(
    () => client.call(host, 'settings.get', { project: p.id }),
    [host, p.id, p.trustColor, p.trustMode],
    [host, p.id],
  )
  const mode = useSave()
  const file = useSave()
  const local = useSave()
  const [ask, setAsk] = useState<'trusted' | 'remove' | null>(null)
  const [gen, setGen] = useState(0) // bumped by Discard: the local form starts over
  const setMode = (m: TrustMode) => (
    setAsk(null),
    mode.go(() => client.call(host, 'project.setTrust', { project: p.id, mode: m }))
  )
  const tr = v?.trust
  // A view built now in the project's own folder workspace (its main checkout), else its first worktree; a toast says how it went.
  const buildIn = state.hosts
    .find((h) => h.name === host)
    ?.workspaces.filter((w) => w.projectId === p.id && !w.archivedAt)
    .sort((a, b) => Number(b.mode === 'folder') - Number(a.mode === 'folder'))[0]
  // Shown in place of Settings, the draft guarded as on leaving the page; its close comes back to this project's Views.
  const c = useContext(Ctx),
    ctx = useRef(c)
  ctx.current = c
  const openView = (name: string) =>
    buildIn
    && ctx.current.guard(
      () =>
        void client.call(host, 'view.open', { workspace: buildIn.id, name }).then(
          ({ port }) =>
            links.view({
              host,
              port,
              name,
              target: buildIn.name,
              at: { workspace: buildIn.id },
              back: { k: 'settings', tab: 'project', host, project: `${host}/${p.id}`, sec: 'views' },
            }),
          (e) => notify(msg(e), 'error'),
        ),
    )
  const buildView = (name: string) =>
    buildIn
    && void client.call(host, 'view.run', { workspace: buildIn.id, name }).then(
      (s) =>
        s.state === 'ready'
          ? notifyAct(
              t('view.toastReady', { name, key: buildIn.name }),
              'ok',
              t('view.open'),
              () => void openView(name),
            )
          : notify(t('view.toastFailed', { name, key: buildIn.name, line: lastLine(s.log) }), 'error'),
      (e) => notify(msg(e), 'error'),
    )
  const removeText = removeProjectText(p.name, workspaces)
  return (
    <>
      <Sec
        id="trust"
        title={t('settings.sec.trust')}
        head={
          <>
            <TrustIcon p={p} />
            <span className="dim mono">
              {host}:{p.path}
            </span>
            <span className="grow" />
            <Mark s={mode} />
          </>
        }
      >
        <div className="modes">
          {MODES.map((m) => (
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
        {ask === 'trusted' && (
          <ConfirmDialog
            text={t('confirm.trusted', { name: p.name })}
            label={t('trust.mode.trusted')}
            danger={false}
            act={() => setMode('trusted')}
            close={() => setAsk(null)}
          />
        )}
        <Err e={mode.err} />
        {v && (
          <>
            <div className="row-actions trust-file">
              <b>{t('settings.project.file')}</b>
              <span className="dim">{v.source ?? t('settings.project.none')}</span>
              {tr && <span className={`badge ${TRUST[tr.state]}`}>{t(`settings.project.state.${tr.state}`)}</span>}
              <span className="grow" />
              <Mark s={file} />
              {p.trustMode === 'ask' && tr?.hash && tr.state !== 'trusted' && (
                <button
                  className="primary"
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
            {v.error && <div className="banner err">{v.error}</div>}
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
      <Err
        e={err}
        retry={reload}
      />
      {v && (
        <LocalForm
          key={gen}
          cur={v.local ?? {}}
          s={local}
          host={host}
          toEnv={toEnv}
          discard={() => setGen(gen + 1)}
          effective={v.effective}
          fileFactory={!!v.fileFactory}
          build={buildIn && ((name) => buildView(name))}
          save={(patch) =>
            local.go(() => client.call(host, 'settings.setLocal', { project: p.id, patch }).then(reload))
          }
        />
      )}
      <Sec
        id="danger"
        title={t('settings.danger')}
        className="danger-zone"
      >
        <div className="danger-row">
          <span className="grow">{removeText}</span>
          <button
            className="danger"
            onClick={() => setAsk('remove')}
          >
            {t('side.removeProject')}
          </button>
        </div>
        {ask === 'remove' && (
          <ConfirmDialog
            text={removeText}
            close={() => setAsk(null)}
            act={() =>
              mode
                .go(() => client.call(host, 'project.remove', { id: p.id, force: true }))
                .then((ok) => ok && removed())
            }
          />
        )}
      </Sec>
    </>
  )
}
