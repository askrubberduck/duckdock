import { hostBrowse, loginLog } from '../../client/hostlogin.ts'
import { readOpenLinks } from '../../client/prefs.ts'
import { notify } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { openUrl, copyText } from '../clip.ts'
import { run } from '../nav.ts'
import { useLinkClick } from '../transcript.tsx'
import { type Nav } from './use-nav.ts'

type LinksModel = Pick<Nav, 'cur' | 'setPop'>
// Links: the transcript's clicks, and how a link opens (prefs openLinks, else asked).
export function useLinks(m: LinksModel) {
  const { cur, setPop } = m
  // A link, as the prefs file's openLinks says (the app's Settings › Open links), else asked; through the host: the
  // open chat's, when remote.
  function openLink(u: string) {
    const host = cur && cur.host.name !== 'local' ? cur.host.name : undefined,
      m = readOpenLinks()
    const ways = linkWays(u, host ? () => run(hostBrowse(host, u, undefined, loginLog)) : undefined)
    if (m === 'host' && host) return ways.h!()
    if (m !== 'ask') return ways.b()
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.openAsk', { url: u }),
      hint: host ? t('tui.openKeys', { host }) : t('tui.openKeysLocal'),
      opts: ways,
    })
  }
  // The ask's choices by letter: h through the host (when there is one), b the system browser, c the clipboard.
  const linkWays = (u: string, viaHost?: () => unknown) => ({
    ...(viaHost && { h: viaHost }),
    b: () => void openUrl(u).then((ok) => ok || notify(t('tui.openFailed', { url: u }))),
    c: () => run(copyText(u).then(() => notify(t('toast.copied', { text: u })))),
  })
  const links = useLinkClick(openLink)

  return { openLink, linkWays, links }
}
export type Links = ReturnType<typeof useLinks>
