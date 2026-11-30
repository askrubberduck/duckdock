// The workspace's artifacts popup (o): a row each, newest first, the published ones marked ●. Enter shows md and text
// in the main view; another type (pdf, html, an image) has its viewer in the app.
import { artName, waitsAgent } from '../../client/artifacts.ts'
import { t } from '../../i18n/index.ts'
import { type Artifact, type ArtifactThread, byteType, isHtml } from '../../protocol.ts'
import { type Item } from './pop.ts'

export function artsItems(
  { arts }: { arts: Artifact[] },
  { show, note }: { show: (a: Artifact) => unknown; note: (text: string) => void },
): Item[] {
  return arts.map((a) => ({
    left: `${a.kind === 'published' ? '●' : '○'} ${artName(a)}`,
    right: a.path,
    run: () => (byteType(a.path) || isHtml(a.path) ? note(t('tui.artInApp', { path: a.path })) : show(a)),
  }))
}

// q on an open artifact (artifacts.html steps 4, 5): a comment into its chat, a new thread on the whole file, then each
// open thread's reply and Resolve. write asks for the text (a prompt) and sends it.
export function artCommentItems(
  { threads }: { threads: ArtifactThread[] },
  a: {
    chat: () => unknown
    write: (title: string, send: (text: string) => Promise<unknown>) => unknown
    open: (text: string) => Promise<unknown>
    note: (thread: string, text: string) => Promise<unknown>
    resolve: (thread: string) => unknown
  },
): Item[] {
  const name = (th: ArtifactThread) => (th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile'))
  return [
    { left: t('tui.artToChat'), right: '', run: a.chat },
    { left: t('tui.artNewThread'), right: '', run: () => a.write(t('tui.artNewThread'), a.open) },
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
