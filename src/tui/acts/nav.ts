import { type useRenderer } from '@opentui/react'

import { type Feedback, feedbackUrl } from '../../client/feedback.ts'
import { scope } from '../../client/scope.ts'
import { flushSeen, state } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import { type ArtView } from '../hooks/use-art-view.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type Composer } from '../hooks/use-composer.ts'
import { type Links } from '../hooks/use-links.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Scripts } from '../hooks/use-scripts.ts'
import { type Scroll } from '../hooks/use-scroll.ts'
import { unbang } from '../nav.ts'
import { dismissShown } from '../notices.ts'
import { toggleRow } from '../panel/ws.tsx'

type NavActsModel = Pick<
  Nav,
  | 'at'
  | 'steps'
  | 'cur'
  | 'cycle'
  | 'filter'
  | 'focusOn'
  | 'focusRef'
  | 'mainRef'
  | 'pickWs'
  | 'setFilter'
  | 'setFocus'
  | 'setPop'
  | 'side'
  | 'tabStep'
  | 'tabTo'
  | 'wsCur'
  | 'wsIds'
  | 'wsPickRef'
>
  & Pick<Scroll, 'scrolled' | 'toBottom'>
  & Pick<Changes, 'filePathRef' | 'files' | 'order' | 'setFilePath'>
  & Pick<Scripts, 'list' | 'setScriptIdx'>
  & Pick<Composer, 'drafts'>
  & Pick<Links, 'openLink'>
  & Pick<ArtView, 'closeArt'> & { activity: string[]; lines: number; r: ReturnType<typeof useRenderer> }
// The bindings that move: focus, tabs, the lists' cursor, scrolling, the filter, the palette, back and quit.
export function navActs(m: NavActsModel) {
  const {
    activity,
    at,
    closeArt,
    cur,
    cycle,
    drafts,
    filePathRef,
    files,
    filter,
    focusOn,
    focusRef,
    lines,
    list,
    mainRef,
    openLink,
    order,
    pickWs,
    r,
    scrolled,
    setFilePath,
    setFilter,
    setFocus,
    setPop,
    setScriptIdx,
    side,
    steps,
    tabStep,
    tabTo,
    toBottom,
    wsCur,
    wsIds,
    wsPickRef,
  } = m
  const w = at?.w
  const scrollMain = (d: number) => (mainRef.current?.scrollBy(d), scrolled())
  const step = <T>(arr: T[], cur: T | undefined, d: number) =>
    arr[Math.max(0, Math.min(arr.length - 1, (cur === undefined ? -1 : arr.indexOf(cur)) + d))]
  // From live state (refs, the store): several keys in one stdin chunk run before the next render.
  function move(d: number) {
    const focus = focusRef.current
    const pick = wsPickRef.current
    if (focus === 'ws') pickWs(step(wsIds, pick && wsIds.includes(pick) ? pick : wsCur, d))
    else if (focus === 'changes') {
      const at = Math.max(0, order.indexOf(files?.findIndex((f) => f.path === filePathRef.current) ?? -1))
      setFilePath(files?.[order[Math.max(0, Math.min(order.length - 1, at + d))]!]?.path)
    } else if (focus === 'scripts') setScriptIdx((i) => Math.max(0, Math.min(list?.length ?? 0, i + d)))
    else scrollMain(d)
  }
  function exit() {
    flushSeen()
    r.destroy()
  } // the destroy listener exits
  const openPalette = () => setPop({ k: 'menu', kind: 'palette', q: '', idx: 0 })
  const feedback = (kind: Feedback) =>
    openLink(feedbackUrl(kind, { client: 'TUI', hosts: state.hosts, host: cur?.host.name ?? at?.h.name }), 'app')
  const ACT: Record<string, (id?: string) => unknown> = {
    // enter on a project row or a host's archive row folds or opens it (panel/ws.tsx)
    open: () => (w ? focusOn(w.parent ? 'changes' : 'composer') : wsCur && !filter?.q ? toggleRow(wsCur) : false), // a filter opens every row
    info: () => (w ? setFocus('main') : false),
    tabPrev: () => tabStep(-1),
    tabNext: () => tabStep(1),
    tab: (id) => void tabTo(steps[Number(id?.slice(-1)) - 1]), // never passes: a digit here is a tab, not a panel
    showMain: () => setFocus('main'),
    viewMain: () => setFocus('main'),
    changesTab: () => (w ? focusOn('changes') : false),
    scriptsTab: () => (w ? focusOn('scripts') : false),
    next: () => cycle(),
    down: () => move(1),
    up: () => move(-1),
    scrollDown: () => scrollMain(Math.max(1, lines >> 1)),
    scrollUp: () => scrollMain(-Math.max(1, lines >> 1)),
    top: () => (mainRef.current?.scrollTo(0), scrolled()),
    bottom: () => toBottom(),
    filter: () => setFilter({ side: 'ws', q: '', typing: true }),
    palette: () => openPalette(),
    search: () => setPop({ k: 'menu', kind: 'search', q: '', idx: 0, title: t('cmd.searchMessages') }),
    // A list's esc: an open artifact first, its filter, the main view back to its list; else the composer. The
    // composer's: a notice.
    back: () =>
      closeArt()
        ? undefined
        : filter
          ? setFilter(null)
          : focusRef.current === 'main'
            ? setFocus(side === 'chats' ? 'composer' : side)
            : focusRef.current !== 'composer' && cur
              ? focusOn('composer')
              : dismissShown(),
    log: () => setPop({ k: 'menu', kind: 'log', q: '', idx: Math.max(0, activity.length - 1) }),
    reportBug: () => feedback('bug'),
    suggestIdea: () => feedback('idea'),
    askQuestion: () => feedback('question'),
    // /quit: asks first while a chat has an unsent draft or images (^c ^c does not).
    quit: () => {
      const n = new Set([
        ...[...drafts.current].filter(([, v]) => unbang(v).trim()).map(([k]) => k),
        ...Object.entries(scope.read('composers').by).flatMap(([k, s]) => (s.atts ? [k] : [])),
      ]).size
      if (!n) return exit()
      setPop({ k: 'choose', at: Date.now(), text: tn('tui.quitDrafts', n), opts: { y: () => exit() } })
    },
  }
  return { move, exit, ACT }
}
export type NavActs = ReturnType<typeof navActs>
