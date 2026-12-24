// The workspace's artifacts popup (o): a row each, newest first, the published ones marked ●, a Claude Doc ↗. Enter shows
// md and text in the main view; another type (pdf, html, an image) has its viewer in the app; a Claude Doc opens its link.
import { artName, waitsAgent } from '../../client/artifacts.ts'
import { t, tn } from '../../i18n/index.ts'
import { type Artifact, type ArtifactThread, byteType, isHtml } from '../../protocol.ts'
import { type Item } from './pop.ts'

export function artsItems(
  { arts, pages }: { arts: Artifact[]; pages: { path: string; open: number }[] }, // pages: of the screen, with threads
  {
    show,
    page,
    note,
    link,
  }: {
    show: (a: Artifact) => unknown
    page: (path: string) => unknown
    note: (text: string) => void
    link: (url: string) => unknown
  },
): Item[] {
  return [
    ...pages.map((p) => ({ left: `▤ ${p.path}`, right: tn('thread.count', p.open), run: () => page(p.path) })),
    ...arts.map((a) => ({
      left: `${a.kind === 'doc' ? '↗' : a.kind === 'published' ? '●' : '○'} ${artName(a)}`,
      right: a.kind === 'doc' ? t('panel.artifact.doc') : a.path,
      run: () =>
        a.kind === 'doc'
          ? link(a.path)
          : byteType(a.path) || isHtml(a.path)
            ? note(t('tui.artInApp', { path: a.path }))
            : show(a),
    })),
  ]
}

// q on an open artifact (artifacts.html steps 4, 5): a comment into its chat, a new thread on the whole file, then each
// open thread's reply and Resolve. write asks for the text (a prompt) and sends it.
export function artCommentItems(
  { threads }: { threads: ArtifactThread[] },
  a: {
    page?: () => unknown // a page of the screen: in the human's own browser
    original?: () => unknown // the Claude Doc it is a copy of (its url): opened as any chat link
    chat: () => unknown
    write: (title: string, send: (text: string) => Promise<unknown>) => unknown
    open: (text: string) => Promise<unknown>
    note: (thread: string, text: string) => Promise<unknown>
    resolve: (thread: string) => unknown
  },
): Item[] {
  const name = (th: ArtifactThread) => (th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile'))
  return [
    ...(a.page ? [{ left: t('tui.pageOpen'), right: '', run: a.page }] : []),
    ...(a.original ? [{ left: t('chat.artifactOriginal'), right: '', run: a.original }] : []),
    { left: t('tui.artToChat'), right: '', run: a.chat },
    ...(a.page ? [] : [{ left: t('tui.artNewThread'), right: '', run: () => a.write(t('tui.artNewThread'), a.open) }]),
    ...threads
      .filter((th) => th.state === 'open')
      .flatMap((th): Item[] => [
        {
          left: `${t('chat.reply')}: ${name(th)}`,
          right: waitsAgent(th) ? t('thread.waits') : '',
          run: () => a.write(name(th), (text) => a.note(th.id, text)),
        },
        { left: `${t('thread.resolve')}: ${name(th)}`, right: '', run: () => a.resolve(th.id) },
      ]),
  ]
}
