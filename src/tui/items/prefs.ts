import { langLabel, linksLabel, profileLabel } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import type { Links } from '../../client/prefs.ts'
import { langOf, t } from '../../i18n/index.ts'
import {
  BROWSER_PROFILES,
  type BrowserProfile,
  OPEN_LINKS,
  type OpenLinks,
  PREF_LANGS,
  type PrefLang,
} from '../../lib/client-choices.ts'
import { isBeta, SHARED_LABS, toggled, type Lab } from '../../lib/labs.ts'
import { ARTIFACT_COPY, ARTIFACT_DIR, COMMENT_WAKE, STYLE_DEFAULT, STYLES, steersOn } from '../../protocol.ts'
import { type FactorySettingsHook } from '../hooks/use-factory-settings.ts'
import { type HostInfo } from '../hooks/use-host-info.ts'
import { C } from '../views.tsx'
import { type Run, type SetPop, type Item } from './pop.ts'

type PrefsModel = {
  lang: PrefLang
  envLang?: string // DUCKDOCK_LANG: it wins over the file's
  openLinks: OpenLinks
  openGitLinks: OpenLinks
  host: { browser?: string; profile: BrowserProfile } // the browser through the host
  browsers: { id: string; name: string }[] // installed on this machine
  dock?: HostInfo['dock'] // every host's (dock.json): chats, artifacts
  groupSteps?: boolean // this client's chats fold steps
  labs?: Lab[] // the feed's and the artifacts' switches; a project's own are in its popup
  copy?: boolean // dock.json is another computer's copy: those switches are read there
}
type Dock = NonNullable<HostInfo['dock']>
type SaveDock = { run: Run; saveDock: FactorySettingsHook['saveDock'] }
// Every host's chats (dock.json): the answer style, each in turn, the human's send mid-turn and the paid suggestion.
const chatItems = (app: Dock, { run, saveDock }: SaveDock): Item[] => {
  const style = app.style ?? STYLE_DEFAULT,
    next = STYLES[(STYLES.indexOf(style) + 1) % STYLES.length]!
  return [
    {
      left: `${t('settings.style')}: ${t(`settings.style.${style}`)}`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ style: next === STYLE_DEFAULT ? null : next })),
    },
    {
      left: `${t('settings.steer')}: ${t(`settings.steer.${steersOn(app) ? 'steer' : 'queue'}`)}`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ steer: !steersOn(app) })),
    },
    {
      left: `${t('settings.suggest')}: ${t(app.suggest ? 'tui.on' : 'tui.off')}`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ suggest: app.suggest ? null : true })),
    },
  ]
}
// Every project's artifact values (dock.json).
const artItems = (app: Dock, { run, saveDock }: SaveDock): Item[] => {
  const copy = app.artifactCopy ?? ARTIFACT_COPY,
    wake = app.commentWake ?? COMMENT_WAKE,
    next = wake === 'always' ? 'idle' : 'always'
  return [
    {
      left: `${t('settings.project.artifactCopy')}: ${t(copy ? 'tui.on' : 'tui.off')}`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ artifactCopy: !copy === ARTIFACT_COPY ? null : !copy })),
    },
    {
      left: `${t('settings.project.artifactDir')}: ${app.artifactDir ?? ARTIFACT_DIR}`,
      right: t('perm.readOnly'),
      fg: C.dim,
      keep: true,
      run: () => notify(t('settings.project.artifactDirHint')),
    },
    {
      left: `${t('settings.project.commentWake')}: ${t(wake === 'idle' ? 'settings.project.wakeIdle' : 'settings.project.wakeAlways')}`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ commentWake: next === COMMENT_WAKE ? null : next })),
    },
  ]
}
const next = <T>(all: readonly T[], cur: T) => all[(all.indexOf(cur) + 1) % all.length]!

// /prefs: Settings › General of the app, in the prefs file both share; enter sets a row's next value at once. lang: the
// language picked applied (setLang and a render).
export function prefsItems(
  m: PrefsModel,
  {
    setPop,
    write,
    lang,
    run,
    saveDock,
  }: { setPop: SetPop; write: (v: Links) => unknown; lang: () => unknown } & SaveDock,
): Item[] {
  const set = (v: Links) => (write(v), setPop((p) => p && { ...p }))
  const browser = m.browsers.find((b) => b.id === m.host.browser) ?? m.browsers[0]
  return [
    m.envLang
      ? { left: t('settings.app.language'), right: langLabel(langOf(m.envLang)), keep: true }
      : {
          left: t('settings.app.language'),
          right: langLabel(m.lang),
          keep: true,
          run: () => (set({ lang: next(PREF_LANGS, m.lang) }), lang()),
        },
    ...(m.envLang ? [{ left: `  ${t('prefs.langEnv')}`, right: '', fg: C.dim, keep: true }] : []),
    {
      left: t('settings.app.openLinks'),
      right: linksLabel(m.openLinks),
      keep: true,
      run: () => set({ openLinks: next(OPEN_LINKS, m.openLinks) }),
    },
    {
      left: t('settings.app.openGitLinks'),
      right: linksLabel(m.openGitLinks),
      keep: true,
      run: () => set({ openGitLinks: next(OPEN_LINKS, m.openGitLinks) }),
    },
    {
      left: t('settings.app.hostBrowser'),
      right: browser?.name ?? m.host.browser ?? '—',
      keep: true,
      run: m.browsers.length > 1 && browser ? () => set({ hostBrowser: next(m.browsers, browser).id }) : undefined,
    },
    {
      left: t('settings.app.browserProfile'),
      right: profileLabel(m.host.profile),
      keep: true,
      run: () => set({ browserProfile: next(BROWSER_PROFILES, m.host.profile) }),
    },
    ...(m.dock ? chatItems(m.dock, { run, saveDock }) : []),
    ...(m.groupSteps !== undefined
      ? [
          {
            left: `${t('settings.groupSteps')}: ${t(m.groupSteps ? 'tui.on' : 'tui.off')}`,
            right: '↻',
            keep: true,
            run: () => void run(saveDock({ groupSteps: m.groupSteps ? false : null })),
          },
        ]
      : []),
    ...(m.labs && m.copy ? [{ left: t('settings.dockCopy'), right: '', fg: C.warn, keep: true }] : []),
    ...(m.labs
      ? [...SHARED_LABS, 'boxes' as const].map((id): Item => ({
          left: `${t(`labs.${id}`)}${isBeta(id) ? ` · ${t('settings.beta')}` : ''}: ${t(m.labs!.includes(id) ? 'tui.on' : 'tui.off')}`,
          right: m.copy && id !== 'boxes' ? '' : '↻',
          keep: true,
          run: m.copy && id !== 'boxes' ? undefined : () => set({ labs: toggled(m.labs!, id) }),
        }))
      : []),
    ...(m.labs?.includes('artifacts') && m.dock ? artItems(m.dock, { run, saveDock }) : []),
    // they nest under this one (use-nav.ts setPop)
    {
      left: `${t('statusline.title')} ›`,
      right: '',
      run: () => setPop({ k: 'menu', kind: 'statusline', q: '', idx: 0, title: t('statusline.title') }),
    },
    { left: `${t('labs.title')} ›`, right: '', run: () => setPop({ k: 'menu', kind: 'labs', q: '', idx: 1 }) },
  ]
}
