import {
  BROWSER_PROFILES,
  type BrowserProfile,
  langLabel,
  linksLabel,
  OPEN_LINKS,
  type OpenLinks,
  PREF_LANGS,
  type PrefLang,
  profileLabel,
} from '../../client/look.ts'
import type { Links } from '../../client/prefs.ts'
import { langOf, t } from '../../i18n/index.ts'
import { C } from '../views.tsx'
import { type SetPop, type Item } from './pop.ts'

type PrefsModel = {
  lang: PrefLang
  envLang?: string // DUCKDOCK_LANG: it wins over the file's
  tips: boolean
  openLinks: OpenLinks
  openGitLinks: OpenLinks
  host: { browser?: string; profile: BrowserProfile } // the browser through the host
  browsers: { id: string; name: string }[] // installed on this machine
}
const next = <T>(all: readonly T[], cur: T) => all[(all.indexOf(cur) + 1) % all.length]!

// /prefs: Settings › General of the app, in the prefs file both share; enter sets a row's next value at once. lang: the
// language picked applied (setLang and a render).
export function prefsItems(
  m: PrefsModel,
  { setPop, write, lang }: { setPop: SetPop; write: (v: Links) => unknown; lang: () => unknown },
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
      left: t('settings.app.tips'),
      right: t(m.tips ? 'tui.on' : 'tui.off'),
      keep: true,
      run: () => set({ tips: !m.tips }),
    },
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
    // they nest under this one (use-nav.ts setPop)
    {
      left: `${t('statusline.title')} ›`,
      right: '',
      run: () => setPop({ k: 'menu', kind: 'statusline', q: '', idx: 0, title: t('statusline.title') }),
    },
    { left: `${t('labs.title')} ›`, right: '', run: () => setPop({ k: 'menu', kind: 'labs', q: '', idx: 1 }) },
  ]
}
