/** @jsxImportSource react */
// Settings › a project's copy: the form of one settings layer (the repository's or the local one), one draft for the
// tabs of ProjectPage that edit it.
import { useEffect, useRef, useState } from 'react'

import { projectInherit } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import {
  type EffectiveSettings,
  type ProjectSettings,
  type SettingsLayer,
  type SettingsView,
  type Inherited,
  LAYOUTS,
  layoutOf,
  type ProjectLayout,
  STYLES,
  RUN_MODE_DEFAULT,
  BOX_IMAGE,
  type BoxNet,
} from '../protocol.ts'
import { BoxNetRows } from './box-net.tsx'
import { lab } from './models.tsx'
import { chip } from './settings-host-factory.tsx'
import { Sec, Mark, Row, TextRow, Over, type Save, rowsOf, objOf, patch, KV, empty, Dirty } from './settings-kit.tsx'
import type { Sub } from './settings-project.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// A layer's settings (cur: the repo's or the local one), the sections of the open tab (one draft for all); Chats ends
// with the effective result; Factory (FactoryPage saves at once) and Overview have none: the Dirty footer stays. from:
// settings.get's, each row's source chip; note: where the layer is kept.
export function LocalForm({
  sub,
  cur,
  save,
  discard,
  off,
  s: sv,
  host,
  toEnv,
  effective: eff,
  under,
  layer,
  origin,
  copy = host,
  from,
  note = t('settings.project.localNote'),
  git = false,
  branches,
  feedLabsOff = false,
}: {
  sub: Sub
  cur: ProjectSettings
  save: (patch: unknown, done: () => void) => void // done: it is saved and read again
  discard: () => void // the form starts over from cur
  off?: string // why nothing saves now
  s: Save
  host: string
  toEnv: () => void
  effective: EffectiveSettings
  under: NonNullable<SettingsView['under']>
  layer: keyof NonNullable<SettingsView['under']> // the one this form edits
  origin: boolean // the copy has a repository: its local layer inherits from it
  copy?: string // its name among its project's copies
  from?: Record<string, SettingsLayer>
  note?: string
  git?: boolean // the copy is a git repository: the layout's default (layoutOf)
  branches?: string[] // the project remote's branches (project.branches), the base branch's choices
  feedLabsOff?: boolean // the Labs' feed is off: no project turns it on (Session.feedOff)
}) {
  const [base, setBase] = useState(cur) // what the draft started from: only the human's edits differ from it
  const [env, setEnv] = useState(rowsOf(cur.env))
  const [f, setF] = useState({
    setup: cur.scripts?.setup ?? '',
    teardown: cur.scripts?.teardown ?? '',
    runMode: cur.scripts?.runMode ?? '',
    image: cur.sandbox?.image ?? '',
    sandboxSetup: cur.sandbox?.setup ?? '',
    network: cur.sandbox?.network ?? '',
    branchPrefix: cur.branchPrefix ?? '',
    baseBranch: cur.baseBranch ?? '',
    prompt: cur.prompt ?? '',
    agentRules: (cur.agentRules ?? []).join('\n'),
    artifactDir: cur.artifactDir ?? '',
    files: (cur.files ?? []).join('\n'),
  })
  const [sites, setSites] = useState(cur.sandbox?.sites) // undefined: as the layers under it
  const [layout, setLayout] = useState<'' | ProjectLayout>(cur.layout ?? '')
  // undefined: this layer leaves it to the layers under it
  const [own, setOwn] = useState<Partial<Inherited>>({
    autoArchiveOnMerge: cur.autoArchiveOnMerge,
    deleteBranchOnArchive: cur.deleteBranchOnArchive,
    pushUpstream: cur.pushUpstream,
    plan: cur.plan,
    style: cur.style,
    subchats: cur.subchats,
    feed: cur.feed,
    artifactCopy: cur.artifactCopy,
    commentWake: cur.commentWake,
    pool: cur.pool,
  })
  const chatsLayout = (layout || eff.layout || layoutOf(git)) === 'chats' // subchats nest only in the chats layout
  const [run, setRun] = useState(
    Object.entries(cur.scripts?.run ?? {}).map(([name, r]) => ({
      ...r,
      name,
      title: r.title ?? '',
      cwd: r.cwd ?? '',
      default: r.default, // a saved false stays, over a lower layer's true
    })),
  )
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v })
  const editRun = (i: number, p: Partial<(typeof run)[number]>) =>
    setRun(run.map((r, n) => (n === i ? { ...r, ...p } : r)))
  const addedRun = useRef(false) // as KV's added; off once that row took the focus, so a return to Scripts takes none
  useEffect(() => void (addedRun.current = false))
  const linesOf = (v: string) =>
    v
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
  const files = linesOf(f.files),
    rules = linesOf(f.agentRules)
  const next: ProjectSettings = {
    env: objOf(env),
    scripts: {
      setup: f.setup,
      teardown: f.teardown,
      runMode: f.runMode,
      run: Object.fromEntries(
        run
          .filter((r) => r.name.trim())
          // without a command a title or a false is no script: a cleared command removes it
          .map(({ name, ...r }) => [
            name.trim(),
            r.command ? r : { command: '', cwd: r.cwd, default: r.default || undefined },
          ]),
      ),
    },
    sandbox: {
      ...base.sandbox,
      ...{ image: f.image.trim(), setup: f.sandboxSetup, sites },
      network: (f.network || undefined) as BoxNet | undefined,
    },
    branchPrefix: f.branchPrefix,
    ...(f.baseBranch.trim() && { baseBranch: f.baseBranch.trim() }),
    prompt: f.prompt,
    agentRules: rules.length ? rules : undefined,
    // untouched: as saved, [] over a lower layer's list too
    files: f.files === (base.files ?? []).join('\n') ? base.files : files.length ? files : undefined,
    ...own,
    ...(layout && { layout }),
    ...(f.artifactDir.trim() && { artifactDir: f.artifactDir.trim() }),
    // not edited in this form: kept as they are
    factory: base.factory,
    permissions: base.permissions,
    spawn: base.spawn,
    tasks: base.tasks,
  }
  const p = patch(base, next) as ProjectSettings
  const // a row without a name yet is not in the patch, but it is the human's
    clean =
      empty(p)
      && env.every(([k, v]) => k.trim() || !v)
      && run.every((r) => r.name.trim() || !(r.command || r.title || r.cwd))
  // A read with another's change: a form without edits starts over from it, a draft keeps its base.
  const read = JSON.stringify(cur),
    seen = useRef(read)
  useEffect(() => {
    if (read === seen.current || !clean || sv.busy) return
    seen.current = read
    if (!empty(patch(base, cur))) discard()
  }, [read, clean, sv.busy])
  const mark = <Mark s={sv} />
  // A row's source chip, then its save's mark if it carries it.
  const src = (k: string, m?: boolean) => (
    <>
      {chip(from?.[k] ?? 'default')}
      {m && mark}
    </>
  )
  // A row of an inherited setting: its control over the layer under this one, saved with the draft. off: why it can not
  // be set (its value as text; an own one of the subchats still resets). A layer over this one that sets it (as stored) is named.
  const u = under[layer],
    // what an empty text field gives: a layer's over this one as it applies, else the one's under it
    below = (k: string): typeof u =>
      layer === 'repo' && ['file', 'local'].includes(from?.[k] ?? '')
        ? {
            ...u,
            ...eff,
            scripts: eff.scripts ? { ...eff.scripts, runMode: eff.scripts.runMode ?? u.scripts.runMode } : u.scripts,
          }
        : u,
    inheritedMode = u.scripts.runMode
  const over = <K extends keyof Inherited>(
    id: string,
    k: K,
    title: string,
    desc: string,
    options: { v: Inherited[K]; label: string; title?: string }[],
    back: string,
    off?: string | false,
  ) => {
    const mine = own[k] !== undefined
    const word = (v: unknown) => options.find((o) => o.v === v)?.label ?? String(v)
    const inherited = u[k],
      labsOff = off && k === 'feed', // the Labs decide: off, whatever a layer says
      at = layer === 'repo' && !labsOff ? from?.[k] : undefined,
      set = (v: Inherited[K] | undefined) => setOwn({ ...own, [k]: v })
    const value = word(eff[k])
    const note =
      at === 'file'
        ? t('settings.project.overFile', { value })
        : at === 'local' && t('settings.project.overLocal', { copy, value })
    return (
      <Row
        id={id}
        title={title}
        desc={
          note ? (
            <>
              {off || desc} <span className="warn">{note}</span>
            </>
          ) : (
            off || desc
          )
        }
        tag={src(k)}
      >
        {off && !(mine && k === 'subchats') ? (
          <span className="muted">{word(labsOff ? false : (own[k] ?? inherited))}</span>
        ) : (
          <Over
            own={mine}
            label={title}
            inherited={word(inherited)}
            onOwn={() => set(inherited)}
            onInherit={() => set(undefined)}
            words={{
              own: t('settings.ownProject'),
              inherit: projectInherit(layer === 'local', origin, back),
            }}
          >
            {off ? (
              <span className="muted">{word(own[k])}</span>
            ) : (
              <Seg
                name={k}
                label={title}
                value={String(own[k])}
                onChange={(x) => set(options.find((o) => String(o.v) === x)?.v)}
                options={options.map((o) => ({ value: String(o.v), label: o.label, title: o.title }))}
              />
            )}
          </Over>
        )}
      </Row>
    )
  }
  const onOff = [
    { v: true, label: t('settings.switchOn') },
    { v: false, label: t('settings.switchOff') },
  ]
  return (
    <>
      {sub === 'git' && (
        <section className="section">
          {git && (
            <TextRow
              id="baseBranch"
              title={t('settings.project.baseBranch')}
              tag={src('baseBranch', true)}
              hint={t('settings.project.baseBranchHint')}
            >
              {/* A branch fetched so far, or any name: hostd fetches it at create time. */}
              <input
                className="input mono"
                list="base-branches"
                aria-label={t('settings.project.baseBranch')}
                value={f.baseBranch}
                onChange={(e) => s('baseBranch')(e.target.value)}
                placeholder={below('baseBranch').baseBranch || t('settings.project.baseBranchDefault')}
              />
              <datalist id="base-branches">
                {(branches ?? []).map((b) => (
                  <option
                    key={b}
                    value={b}
                  />
                ))}
              </datalist>
            </TextRow>
          )}
          <TextRow
            id="branchPrefix"
            title={t('settings.project.branchPrefix')}
            tag={src('branchPrefix', true)}
            hint={t('settings.project.branchPrefixHint')}
          >
            <input
              className="input mono"
              aria-label={t('settings.project.branchPrefix')}
              value={f.branchPrefix}
              onChange={(e) => s('branchPrefix')(e.target.value)}
              placeholder={below('branchPrefix').branchPrefix}
            />
          </TextRow>
          {over(
            'autoArchive',
            'autoArchiveOnMerge',
            t('settings.project.autoArchive'),
            t('settings.project.autoArchiveHint'),
            onOff,
            t('settings.asHost'),
          )}
          {git && (
            <>
              {over(
                'deleteBranch',
                'deleteBranchOnArchive',
                t('settings.project.deleteBranch'),
                t('settings.project.deleteBranchHint'),
                onOff,
                t('settings.asHost'),
              )}
              {over(
                'pushUpstream',
                'pushUpstream',
                t('settings.project.pushUpstream'),
                t('settings.project.pushUpstreamHint'),
                onOff,
                t('settings.asHost'),
              )}
            </>
          )}
          <TextRow
            id="files"
            title={t('settings.project.files')}
            tag={src('files', true)}
            hint={t('settings.project.filesHint')}
            className="wide"
          >
            <textarea
              rows={2}
              className="textarea mono"
              aria-label={t('settings.project.files')}
              value={f.files}
              onChange={(e) => s('files')(e.target.value)}
              placeholder={
                below('files').files?.length ? below('files').files!.join('\n') : '.env\nconfig/*.local.json'
              }
            />
          </TextRow>
        </section>
      )}
      {sub === 'scripts' && (
        <>
          <section className="section">
            <TextRow
              id="scripts"
              title={t('settings.project.setup')}
              tag={src('scripts.setup', true)}
              hint={t('settings.project.setupPlaceholder')}
              className="wide"
            >
              <input
                className="input mono"
                aria-label={t('settings.project.setup')}
                value={f.setup}
                onChange={(e) => s('setup')(e.target.value)}
                placeholder={below('scripts.setup').scripts.setup}
              />
            </TextRow>
            <TextRow
              id="teardown"
              title={t('settings.project.teardown')}
              tag={src('scripts.teardown')}
              hint={t('settings.project.teardownPlaceholder')}
              className="wide"
            >
              <input
                className="input mono"
                aria-label={t('settings.project.teardown')}
                value={f.teardown}
                onChange={(e) => s('teardown')(e.target.value)}
                placeholder={below('scripts.teardown').scripts.teardown}
              />
            </TextRow>
            <Row
              id="runMode"
              title={t('settings.project.runMode')}
              desc={t('settings.project.runModeHint')}
              tag={src('scripts.runMode')}
            >
              {/* the inherited mode shows picked; a pick of it is none of the layer's own */}
              <Seg
                name="runMode"
                value={f.runMode || inheritedMode}
                onChange={(m) => s('runMode')(m === inheritedMode ? '' : m)}
                options={[
                  { value: RUN_MODE_DEFAULT, label: t('settings.project.runModeDefault') },
                  { value: 'nonconcurrent', label: t('settings.project.nonconcurrent') },
                ]}
              />
            </Row>
            <Sec
              id="runScripts"
              title={
                <>
                  {t('settings.project.runScripts')} {src('scripts.run')}
                </>
              }
              className="text-row p-runs"
            >
              <div className="vstack gap-1 items-start">
                {run.map((r, i) => (
                  <div
                    key={i}
                    className="hrow gap-1 flex-wrap w-full"
                  >
                    <input
                      className="input mono grow"
                      style={{ maxWidth: 100 }}
                      value={r.name}
                      placeholder={t('common.name')}
                      aria-label={t('common.name')}
                      autoFocus={addedRun.current && i === run.length - 1}
                      onChange={(e) => editRun(i, { name: e.target.value })}
                    />
                    <input
                      className="input grow"
                      style={{ maxWidth: 168 }}
                      value={r.title}
                      placeholder={t('settings.project.runTitle')}
                      aria-label={t('settings.project.runTitle')}
                      onChange={(e) => editRun(i, { title: e.target.value })}
                    />
                    <input
                      className="input mono grow"
                      value={r.command}
                      placeholder={t('common.command')}
                      aria-label={t('common.command')}
                      onChange={(e) => editRun(i, { command: e.target.value })}
                    />
                    <input
                      className="input mono grow"
                      style={{ maxWidth: 88 }}
                      value={r.cwd}
                      placeholder={t('settings.project.cwd')}
                      aria-label={t('settings.project.cwd')}
                      onChange={(e) => editRun(i, { cwd: e.target.value })}
                    />
                    <label
                      className="hstack gap-1"
                      title={t('settings.project.defaultTip')}
                    >
                      <input
                        type="radio"
                        checked={!!r.default}
                        onChange={() =>
                          setRun(run.map((x, n) => ({ ...x, default: n === i || (x.default ? undefined : x.default) })))
                        }
                      />{' '}
                      {t('common.default')}
                    </label>
                    <IconButton
                      icon="trash"
                      className="danger"
                      label={t('common.remove')}
                      onClick={() => setRun(run.filter((_, n) => n !== i))}
                    />
                  </div>
                ))}
                <button
                  className="btn sm"
                  onClick={() => (
                    (addedRun.current = true),
                    setRun([...run, { name: '', title: '', command: '', cwd: '', default: !run.length || undefined }])
                  )}
                >
                  <Icon
                    name="plus"
                    size={12}
                  />{' '}
                  {t('settings.project.addScript')}
                </button>
              </div>
            </Sec>
            <small className="muted">{t('settings.project.scriptsShare', { page: t('settings.repo.overview') })}</small>
          </section>
          {git && (
            <Sec
              id="sandbox"
              title={t('settings.project.sandbox')}
            >
              <TextRow
                id="sandboxImage"
                title={t('settings.project.sandboxImage')}
                tag={src('sandbox.image')}
                hint={t('settings.project.sandboxImageHint')}
                className="wide"
              >
                <input
                  className="input mono"
                  aria-label={t('settings.project.sandboxImage')}
                  value={f.image}
                  onChange={(e) => s('image')(e.target.value)}
                  placeholder={below('sandbox.image').sandbox?.image || BOX_IMAGE}
                />
              </TextRow>
              <TextRow
                id="sandboxSetup"
                title={t('settings.project.sandboxSetup')}
                tag={src('sandbox.setup')}
                hint={t('settings.project.sandboxSetupHint')}
                className="wide"
              >
                <input
                  className="input mono"
                  aria-label={t('settings.project.sandboxSetup')}
                  value={f.sandboxSetup}
                  onChange={(e) => s('sandboxSetup')(e.target.value)}
                  placeholder={below('sandbox.setup').sandbox?.setup}
                />
              </TextRow>
              <BoxNetRows
                net={f.network as BoxNet | ''}
                under={u.sandbox?.network}
                setNet={s('network')}
                sites={sites ?? u.sandbox?.sites ?? []}
                // the same as under it: inherited again
                setSites={(l) => setSites(l.join() === (u.sandbox?.sites ?? []).join() ? undefined : l)}
                tag={src('sandbox.network')}
                sitesTag={src('sandbox.sites')}
              />
            </Sec>
          )}
          <Sec
            id="variables"
            title={<span title={note}>{t('settings.sec.variables')}</span>}
            head={
              <>
                <span className="grow" />
                {src('env', true)}
              </>
            }
          >
            <fieldset
              className="host-page"
              disabled={isRemote}
            >
              <KV
                rows={env}
                set={setEnv}
                err={sv.err}
                at="local.env"
              />
            </fieldset>
            {isRemote && <small className="muted">{t('env.onComputer')}</small>}
            <small className="muted">
              {t('settings.project.envOverrides')}{' '}
              <button
                type="button"
                className="link"
                onClick={toEnv}
              >
                {t('env.hostLink', { host })}
              </button>
            </small>
          </Sec>
        </>
      )}
      {sub === 'chats' && (
        <>
          <section className="section">
            <TextRow
              id="prompt"
              title={t('settings.project.prompt')}
              tag={src('prompt', true)}
              hint={t('settings.project.promptPlaceholder')}
              className="wide"
            >
              <textarea
                className="textarea"
                rows={3}
                aria-label={t('settings.project.prompt')}
                value={f.prompt}
                onChange={(e) => s('prompt')(e.target.value)}
              />
            </TextRow>
            <TextRow
              id="agentRules"
              title={t('settings.project.agentRules')}
              tag={src('agentRules')}
              hint={t('settings.project.agentRulesHint')}
              className="wide"
            >
              <textarea
                className="textarea"
                rows={2}
                aria-label={t('settings.project.agentRules')}
                value={f.agentRules}
                onChange={(e) => s('agentRules')(e.target.value)}
              />
            </TextRow>
            {over(
              'plan',
              'plan',
              t('settings.project.plan'),
              t('settings.project.planHint'),
              onOff,
              t('settings.asHost'),
            )}
            {over(
              'style',
              'style',
              t('settings.project.style'),
              '',
              STYLES.map((v) => ({
                v,
                label: v === 'none' ? t('settings.style.none') : v,
                title: t(`settings.style.${v}Hint`),
              })),
              t('settings.asHost'),
            )}
          </section>
          <Sec
            id="sidebar"
            title={t('settings.repo.sidebar')}
          >
            <Row
              id="layout"
              title={t('settings.project.layout')}
              desc={t('settings.project.layoutHint')}
              tag={src('layout')}
            >
              <Seg
                name="layout"
                value={layout}
                onChange={setLayout}
                options={[
                  {
                    value: '',
                    label: t('settings.project.layoutDefault', { layout: t(`layout.${u.layout ?? layoutOf(git)}`) }),
                  },
                  ...LAYOUTS.toReversed().map((v) => ({ value: v, label: t(`layout.${v}`) })),
                ]}
              />
            </Row>
            {over(
              'subchats',
              'subchats',
              t('settings.project.subchats'),
              t('settings.project.subchatsHint'),
              onOff,
              t('settings.project.byDefault'),
              !chatsLayout && t('settings.project.subchatsOff'),
            )}
            {over(
              'feed',
              'feed',
              t('settings.feed'),
              t('settings.project.feedHint'),
              onOff,
              t('settings.project.byDefault'),
              feedLabsOff && t('settings.project.feedLabsOff'),
            )}
            {lab('boxes')
              && over(
                'pool',
                'pool',
                t('box.pool'),
                t('settings.project.poolHint'),
                onOff,
                t('settings.project.byDefault'),
              )}
          </Sec>
          {lab('artifacts') && (
            <Sec
              id="artifacts"
              title={t('labs.artifacts')}
              head={<span className="lab-tag beta">{t('settings.beta')}</span>}
            >
              {over(
                'artifactCopy',
                'artifactCopy',
                t('settings.project.artifactCopy'),
                t('settings.project.artifactCopyHint'),
                onOff,
                t('settings.asHost'),
              )}
              <TextRow
                id="artifactDir"
                title={t('settings.project.artifactDir')}
                tag={src('artifactDir', true)}
                hint={t('settings.project.artifactDirHint')}
              >
                <input
                  className="input mono"
                  aria-label={t('settings.project.artifactDir')}
                  value={f.artifactDir}
                  onChange={(e) => s('artifactDir')(e.target.value)}
                  placeholder={below('artifactDir').artifactDir}
                />
              </TextRow>
              {over(
                'commentWake',
                'commentWake',
                t('settings.project.commentWake'),
                t('settings.project.commentWakeHint'),
                [
                  { v: 'always', label: t('settings.project.wakeAlways') },
                  { v: 'idle', label: t('settings.project.wakeIdle') },
                ],
                t('settings.asHost'),
              )}
            </Sec>
          )}
          <details className="section">
            <summary>
              <b>{t('settings.project.effective')}</b>{' '}
              <span className="muted">{t('settings.project.effectiveNote')}</span>
            </summary>
            <pre className="log">{JSON.stringify(eff, null, 2)}</pre>
          </details>
        </>
      )}
      <Dirty
        on={!empty(p)}
        s={sv}
        discard={discard}
        save={() => save(p, () => setBase(next))}
        blocked={off}
      />
    </>
  )
}
