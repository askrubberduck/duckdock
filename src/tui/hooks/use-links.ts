import { hostBrowse } from '../../client/hosts/browse.ts'
import { hostForward, hostUnforward } from '../../client/hosts/forward.ts'
import { loginLog } from '../../client/hosts/held.ts'
import { type LinkKind, linkWay } from '../../client/links.ts'
import { notify, run } from '../../client/notices.ts'
import { bindForwards } from '../../client/ports/forwards.ts'
import { macUrl } from '../../client/ports/loopback.ts'
import { readOpenGitLinks, readOpenLinks } from '../../client/prefs.ts'
import { TICKET_KEY } from '../../client/tickets/links.ts'
import { t } from '../../i18n/index.ts'
import { openUrl, copyText } from '../clip.ts'
import { chatOrigin } from '../nav.ts'
import { useLinkClick } from '../transcript/text.tsx'
import { type Nav } from './use-nav.ts'

bindForwards(hostUnforward) // a workspace port's forward, given back once it stops listening

type LinksModel = Pick<Nav, 'cur' | 'setPop'> & {
  late: { showTicket: (k: string, origin?: string) => void; openTag: (tag: string) => void }
}
// Links: the transcript's clicks, and how a link opens (prefs openLinks, else asked).
export function useLinks(m: LinksModel) {
  const { cur, setPop, late } = m
  // A link, as its kind's prefs key says (openLinks, a git or ticket link's openGitLinks), else asked; through the
  // host: at, else the open chat's, when remote (an app link: never). A ticket key's (md.ts ticketMd, TicketText): its
  // popup, read in the chat's project. A message's tag (transcript/text.tsx RefText): its chat or file.
  function openLink(u: string, kind: LinkKind, at?: string) {
    if (TICKET_KEY.test(u)) return late.showTicket(u, cur && chatOrigin(cur))
    if (u.startsWith('@')) return late.openTag(u)
    const via = at ?? cur?.host.name
    const { host, mode: m } = linkWay(kind, via !== 'local' ? via : undefined, {
      openLinks: readOpenLinks(),
      openGitLinks: readOpenGitLinks(),
    })
    const ways = linkWays(u, host ? () => run(hostBrowse(host, u, undefined, loginLog)) : undefined, host)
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
  // b, the system browser: a remote host's loopback link through a forward of its port (client/ports/loopback.ts)
  const linkWays = (u: string, viaHost?: () => unknown, host?: string) => ({
    ...(viaHost && { h: viaHost }),
    b: () =>
      run(
        macUrl(u, host, (h, p, v6) => hostForward(h, p, loginLog, v6)).then((x) =>
          openUrl(x).then((ok) => void (ok || notify(t('tui.openFailed', { url: x })))),
        ),
      ),
    c: () => run(copyText(u).then(() => notify(t('toast.copied', { text: u })))),
  })
  const links = useLinkClick((u) => openLink(u, 'host'))

  return { openLink, linkWays, links }
}
export type Links = ReturnType<typeof useLinks>
