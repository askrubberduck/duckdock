import { hostBrowse, loginLog } from '../../client/hostlogin.ts'
import { type LinkKind, linkWay } from '../../client/links.ts'
import { readOpenGitLinks, readOpenLinks } from '../../client/prefs.ts'
import { notify } from '../../client/store.ts'
import { TICKET_KEY } from '../../client/ticket-links.ts'
import { t } from '../../i18n/index.ts'
import { openUrl, copyText } from '../clip.ts'
import { chatOrigin, run } from '../nav.ts'
import { useLinkClick } from '../transcript.tsx'
import { type Nav } from './use-nav.ts'

type LinksModel = Pick<Nav, 'cur' | 'setPop'> & { late: { showTicket: (k: string, origin?: string) => void } }
// Links: the transcript's clicks, and how a link opens (prefs openLinks, else asked).
export function useLinks(m: LinksModel) {
  const { cur, setPop, late } = m
  // A link, as its kind's prefs key says (openLinks, a git or ticket link's openGitLinks), else asked; through the
  // host: at, else the open chat's, when remote (an app link: never). A ticket key's (md.ts ticketMd, TicketText): its
  // popup, read in the chat's project.
  function openLink(u: string, kind: LinkKind, at?: string) {
    if (TICKET_KEY.test(u)) return late.showTicket(u, cur && chatOrigin(cur))
    const via = at ?? cur?.host.name
    const { host, mode: m } = linkWay(kind, via !== 'local' ? via : undefined, {
      openLinks: readOpenLinks(),
      openGitLinks: readOpenGitLinks(),
    })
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
  const links = useLinkClick((u) => openLink(u, 'host'))

  return { openLink, linkWays, links }
}
export type Links = ReturnType<typeof useLinks>
