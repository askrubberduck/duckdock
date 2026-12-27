/** @jsxImportSource react */
// The main area's All changes view (lazy chunk: @pierre/diffs + shiki are big), over the panel's model (changes.tsx):
// every file's diff under a sticky header that folds it; the file picked (the panel's list) is scrolled to. A gutter "+"
// (or a drag over it, or line numbers picked then "+") opens a comment box under the lines; its text goes to the chat's
// draft (main.tsx, under this view).
// @pierre/diffs' CodeView owns the list: it sizes every file from its line counts before rendering any, renders only
// what is on screen, keeps the headers sticky and scrolls to a file with its own spring (and keeps it there while
// files above it are measured).
import { type ExpandedHunksMap, type FileDiffMetadata, hydratePartialDiff, parsePatchFiles } from '@pierre/diffs'
import { CodeView, type CodeViewDiffItem, type CodeViewHandle, WorkerPoolContext } from '@pierre/diffs/react'
import { getOrCreateWorkerPoolSingleton } from '@pierre/diffs/worker'
// shiki in workers: a file coming on screen is highlighted off the main thread, so a scroll does not stall on it (the
// pool falls back to the main thread if its workers fail to start)
// @ts-expect-error: a file import is its URL (bun), not the module the package types
import worker from '@pierre/diffs/worker/worker-portable.js' with { type: 'file' }
import { type ReactNode, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import { type ChangedFile, fileNote as note } from '../client/changes.ts'
import type { LineRange, LineThread } from '../client/line-threads.ts'
import { t, tn } from '../i18n/index.ts'
import type { DiffSides } from '../protocol.ts'
import { BaseChip, type Changes, FileName, rangeLabel } from './changes.tsx'
import { MOD } from './keys.ts'
import { usePhone } from './phone.tsx'
import { prefs, reduced, setPrefs } from './prefs.ts'
import { LineThreadCard } from './threads.tsx'
import { Chev } from './ui/icons.tsx'
import { type MenuItems, Seg } from './ui/menu.tsx'
import { Empty, IconButton, Loading } from './ui/ui.tsx'

// ponytail: a file this big starts folded, so one generated file does not stall the view; unfold renders it (one
// hostd cut, DiffStat.cut, has only its note to show and starts open).
const BIG = 1500
// The header's height (style-dock.css .diff-head): CodeView lays every file out from it before one is on screen.
const HEAD = 36
export type Box = { path: string; range: LineRange }
// thread: a second send, to a thread on the file (an artifact's, code-file.tsx)
export interface Acts {
  open: (b: Box) => void
  close: () => void
  submit: (b: Box, text: string) => void
  thread?: (b: Box, text: string) => void
}
// A diff range's card goes under its end line, on its end's side.
const endOf = (r: LineRange) =>
  ({ side: r.endSide ?? r.side ?? 'additions', lineNumber: r.endSide ? r.end : Math.max(r.start, r.end) }) as const
// A line annotation's own data: a thread's id; the comment box has none.
export type Mark = { id?: string }
export const NO_THREADS: LineThread[] = []

// The line threads of one CodeView: each thread a card on its lines, and the open comment box under its lines. on: a
// file's threads. marks: a file's annotations by range (each view puts a range on its line). render: an annotation's
// card or box. focus: a card that opens to edit, once for each n.
export type Focus = { id: string; n: number } | null
export function lineThreads(threads: LineThread[], box: Box | null, acts: RefObject<Acts>, focus?: Focus) {
  const on = (path: string) => threads.filter((th) => th.path === path)
  return {
    on,
    // the focus's n when its card is in path: the item draws again for it
    focused: (path: string) => (focus && on(path).some((th) => th.id === focus.id) ? focus.n : 0),
    marks: (path: string): { range: LineRange; metadata: Mark }[] => [
      ...on(path).map((th) => ({ range: th.range, metadata: { id: th.id } })),
      ...(box?.path === path ? [{ range: box.range, metadata: {} }] : []),
    ],
    render: (m: Mark, path: string) => {
      if (m.id === undefined)
        return (
          box?.path === path && (
            <CommentBox
              path={path}
              range={box.range}
              acts={acts}
            />
          )
        )
      const th = threads.find((x) => x.id === m.id)
      return (
        th && (
          <LineThreadCard
            // the renderer keys annotations by index: a card's state stays with its thread; a focus opens it anew
            key={focus?.id === th.id ? `${th.id}#${focus.n}` : th.id}
            editing={focus?.id === th.id}
            th={th}
            head={<span className="trunc">{rangeLabel(th.range)}</span>}
            aside={
              th.state !== 'draft' && (
                <span className="muted">{t(th.state === 'open' ? 'thread.open' : 'thread.resolved')}</span>
              )
            }
            quote={th.path}
          />
        )
      )
    },
  }
}

const CHANGE = { A: 'new', D: 'deleted', M: 'change', R: 'rename-pure' } as const
export const THEME = { dark: 'pierre-dark', light: 'pierre-light' } as const
// The window's background, not the theme's (the theme sets these on :host in an earlier layer). The "N unmodified
// lines" bar is a flat full-width line on that ground, as the kit's .diff-hunk; its height and margins stay the
// library's, which its virtual layout counts on.
export const CSS = `:host { --diffs-light-bg: var(--bg); --diffs-dark-bg: var(--bg); --diffs-bg-separator-override: var(--bg); }
[data-separator] { font-family: var(--font-mono); }
[data-separator-wrapper] { padding-inline: 0; box-shadow: inset 0 -1px var(--border); }
[data-separator] * { border-radius: 0; }
[data-separator-content], [data-expand-button] { color: var(--fg-muted); font-size: var(--t-xs); }`
// Whole lines (0: no cut, no highlight limit); the pool's value wins over a view's, so both take it.
const tokenizeMaxLineLength = 0
// Cmd/Ctrl+F stays the browser's: the library's find panel is not ours.
export const VIEW = { tokenizeMaxLineLength, searchOptions: { disableShortcuts: true } } as const

// The one worker pool, for the app's life. The library's provider ends it with its last user, so each file opened
// alone started the workers and loaded shiki again: seconds before its highlight. No window (a server render): none.
export const Pool = ({ children }: { children: ReactNode }) => (
  <WorkerPoolContext.Provider
    value={
      typeof window === 'undefined'
        ? undefined
        : getOrCreateWorkerPoolSingleton({
            poolOptions: { workerFactory: () => new Worker(worker as string), poolSize: 2 },
            highlighterOptions: { theme: THEME, tokenizeMaxLineLength },
          })
    }
  >
    {children}
  </WorkerPoolContext.Provider>
)

// A file's diff as CodeView takes it; one with no hunks (binary, a pure rename, cut) an empty one, its note in the header.
function toDiff(f: ChangedFile): FileDiffMetadata {
  const d = f.hunks ? parsePatchFiles(f.patch)[0]?.files[0] : undefined
  return (
    d ?? {
      name: f.path,
      prevName: f.prev,
      type: CHANGE[f.status],
      hunks: [],
      splitLineCount: 0,
      unifiedLineCount: 0,
      isPartial: true,
      deletionLines: [],
      additionLines: [],
      deletionCharacterCount: 0,
      additionCharacterCount: 0,
    }
  )
}

// The unchanged lines before each hunk and after the last, as [start, end) of the old side: the agent's edits do not
// move those.
function gaps(hunks: FileDiffMetadata['hunks']) {
  let from = 0
  return [...hunks, null].map((h) => {
    const at = h ? h.deletionStart - (h.deletionCount ? 1 : 0) : Infinity,
      gap = [from, at] as const
    if (h) from = at + h.deletionCount
    return gap
  })
}
// The library keeps what is expanded by the gap's index, which a hunk more or less moves: the same lines in the new
// hunks' gaps. A gap opens from its ends only, so lines now in its middle (their hunk is gone) open to the nearer end.
function carry(was: FileDiffMetadata['hunks'], open: ExpandedHunksMap, now: FileDiffMetadata['hunks']) {
  const shown = gaps(was).flatMap(([s, e], i) => {
    const { fromStart = 0, fromEnd = 0 } = open.get(i) ?? {}
    return [[s, Math.min(s + fromStart, e)] as const, ...(e < Infinity ? [[Math.max(e - fromEnd, s), e] as const] : [])]
  })
  const next: ExpandedHunksMap = new Map()
  for (const [i, [s, e]] of gaps(now).entries()) {
    const r = { fromStart: 0, fromEnd: 0 }
    for (const [a, b] of shown) {
      const top = Math.min(b, e) - s,
        bottom = e - Math.max(a, s)
      if (Math.max(a, s) >= Math.min(b, e)) continue
      if (top <= bottom) r.fromStart = Math.max(r.fromStart, top)
      else r.fromEnd = Math.max(r.fromEnd, bottom)
    }
    if (r.fromStart || r.fromEnd) next.set(i, r)
  }
  return next
}

// comment: a comment's text for the file's lines, appended to the chat's draft; none: no gutter "+" (the factory card's).
// threads: cards on their lines; keep each thread's object while it stays the same (a new one draws its file again).
export default function ChangesView({
  c,
  menu,
  comment,
  threads = NO_THREADS,
  focus,
}: {
  c: Changes
  menu: { dots: (items: () => MenuItems) => React.ReactNode; items: (f: ChangedFile) => MenuItems }
  comment?: (path: string, r: LineRange, text: string) => void
  threads?: LineThread[]
  focus?: Focus
}) {
  const [folded, setFolded] = useState<Map<string, boolean>>(new Map()) // by path; unset: BIG files only
  const [findOpen, setFindOpen] = useState(false)
  const [findQ, setFindQ] = useState('')
  const [findAt, setFindAt] = useState(0)
  const [box, setBox] = useState<Box | null>(null)
  const [lit, setLit] = useState<string | null>(null) // the header just scrolled to: it flashes
  const view = useRef<CodeViewHandle<Mark, undefined>>(null)
  const jumped = useRef(false) // the first jump is instant: the view just opened
  // a phone, or a chat width below full (the diff takes it: style-dock.css), has no room for two sides
  const phone = usePhone(),
    oneCol = phone || prefs().chatWidth !== 'full',
    style = oneCol ? 'unified' : (prefs().diffStyle ?? 'unified')
  const acts = useRef<Acts>(null!)
  acts.current = {
    open: setBox,
    close: () => setBox(null),
    submit: (b, text) => (comment?.(b.path, b.range, text), setBox(null)),
  }
  const lines = lineThreads(threads, box, acts, focus)
  const { files, order } = c
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files])
  const hits = useMemo(() => {
    const needle = findQ.trim().toLowerCase()
    if (!needle) return [] as string[]
    return order
      .map((i) => files[i]!)
      .filter((f) => f.path.toLowerCase().includes(needle) || f.patch?.toLowerCase().includes(needle))
      .map((f) => f.path)
  }, [findQ, files, order])
  const jumpFile = (path: string) => {
    setFolded((m) => (m.get(path) === true ? new Map(m).set(path, false) : m))
    c.show(path, false)
    view.current?.scrollTo({ type: 'item', id: path, behavior: 'smooth' })
  }
  const stepFile = (d: -1 | 1) => {
    if (!order.length) return
    const paths = order.map((i) => files[i]!.path)
    const cur = c.sel ? paths.indexOf(c.sel) : -1
    const next = paths[(cur + d + paths.length) % paths.length]!
    jumpFile(next)
  }
  const allFolded = files.length > 0 && files.every((f) => folded.get(f.path) === true)
  const toggleAll = () => {
    const next = new Map<string, boolean>()
    for (const f of files) next.set(f.path, !allFolded)
    setFolded(next)
  }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFindOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Both sides' text. Without its trees (DiffSides: hostd outside git, the mock) a diff does not expand, nor does a side
  // that is binary or too large.
  const sides = c.res?.sides,
    trees = sides ? `${sides.from}:${sides.to}` : ''
  const blob = useRef(c.blob)
  blob.current = c.blob
  const load = async ({ from, to }: DiffSides, d: FileDiffMetadata) => {
    const was = d.prevName ?? d.name
    const [a, b] = await Promise.all([blob.current(from, was), blob.current(to, d.name)])
    if (a.text === null || b.text === null) throw new Error(`${d.name}: too large or binary to expand`)
    // cacheKey: what a diff needs to be highlighted before it shows
    return {
      oldFile: { name: was, contents: a.text, cacheKey: `${from}:${was}` },
      newFile: { name: d.name, contents: b.text, cacheKey: `${to}:${d.name}` },
    }
  }
  // A file's diff keeps its object while its patch stays (its index line names both blobs): CodeView holds an expanded
  // file's whole text on that object. An expanded file whose patch changed keeps the old one until the new has its text.
  const made = useRef(new Map<string, { patch: string; d: FileDiffMetadata }>())
  const [loaded, setLoaded] = useState(0)
  const diffs = useMemo(() => {
    made.current = new Map(
      files.map((f) => {
        const was = made.current.get(f.path),
          keep = was && (was.patch === f.patch || (sides && !was.d.isPartial))
        return [f.path, keep ? was : { patch: f.patch, d: toDiff(f) }]
      }),
    )
    return new Map([...made.current].map(([path, x]) => [path, x.d]))
  }, [files, loaded])
  useEffect(() => {
    if (!sides) return
    let live = true
    for (const f of files) {
      const was = made.current.get(f.path)
      if (!was || was.patch === f.patch) continue
      const d = toDiff(f)
      const swap = async () => {
        await load(sides, d).then(
          (x) => live && hydratePartialDiff('merge', d, x),
          () => {}, // no text: it shows closed
        )
        const it = view.current
          ?.getInstance()
          ?.getRenderedItems()
          .find((x) => x.id === f.path)
        if (live && it?.type === 'diff') {
          // CodeView draws the old diff until the new one is highlighted, but opens it by the new map at once
          await it.instance.primeHighlightCache(d)
          // not public in the library: its next layout takes it, with the item's new diff
          if (live)
            it.instance['pendingExpandedHunks'] = carry(
              was.d.hunks,
              it.instance['pendingExpandedHunks'] ?? it.instance['hunksRenderer'].getExpandedHunksMap(),
              d.hunks,
            )
        }
        if (!live) return
        made.current.set(f.path, { patch: f.patch, d })
        flushSync(() => setLoaded((n) => n + 1)) // no frame between the map and its diff
      }
      void swap()
    }
    return () => void (live = false)
  }, [files])
  const isOpen = (f: ChangedFile) => !!f.hunks && !(folded.get(f.path) ?? (!f.cut && f.added + f.removed > BIG))
  // A header click picks its file and folds or unfolds it. A file folded while its header is stuck (scrolled inside it)
  // keeps its header where it is, not the next file's code.
  const toggle = (f: ChangedFile, el?: Element) => {
    c.show(f.path, false)
    if (!f.hunks) return
    const item = el?.closest('diffs-container'),
      root = el?.closest('.diff-body')
    if (isOpen(f) && item && root && item.getBoundingClientRect().top < root.getBoundingClientRect().top)
      view.current?.scrollTo({ type: 'item', id: f.path, align: 'start', behavior: 'instant' })
    setFolded((m) => new Map(m).set(f.path, isOpen(f)))
  }
  // CodeView takes an item again only when its version moves: a new diff, a fold, the comment box, its threads.
  const vers = useRef(new Map<string, { k: unknown[]; v: number }>())
  const ver = (id: string, k: unknown[]) => {
    const o = vers.current.get(id)
    if (o && o.k.length === k.length && o.k.every((x, i) => x === k[i])) return o.v
    const v = (o?.v ?? 0) + 1
    return (vers.current.set(id, { k, v }), v)
  }
  const items = order.map((i): CodeViewDiffItem<Mark> => {
    const f = files[i]!,
      fileDiff = diffs.get(f.path)!,
      collapsed = !isOpen(f),
      b = box?.path === f.path ? box.range : null
    const annotations = lines.marks(f.path).map(({ range: r, metadata }) => ({ ...endOf(r), metadata }))
    return {
      id: f.path,
      type: 'diff',
      fileDiff,
      collapsed,
      annotations,
      version: ver(f.path, [fileDiff, collapsed, b, lines.focused(f.path), ...lines.on(f.path)]),
    }
  })
  // The lines around a change (file-view.html 4): both sides' text, read at a file's first expand.
  const options = useMemo(
    () =>
      ({
        ...(sides && {
          expansionLineCount: 20,
          loadDiffFiles: (d: FileDiffMetadata) => load(sides, d),
        }),
        ...VIEW,
        theme: THEME,
        themeType: prefs().theme,
        unsafeCSS: CSS,
        diffStyle: style,
        stickyHeaders: true,
        itemMetrics: { diffHeaderHeight: HEAD },
        disableLineNumbers: !prefs().lineNumbers,
        enableGutterUtility: !!comment,
        enableLineSelection: true,
        onGutterUtilityClick: (range: LineRange, ctx: { item: { id: string } }) =>
          acts.current.open({ path: ctx.item.id, range }),
      }) as const,
    [prefs().theme, prefs().lineNumbers, style, trees],
  )
  // The file picked, once it is listed (and again on every pick of it).
  const ready = items.length > 0
  useEffect(() => {
    if (!c.sel || !ready || !byPath.has(c.sel)) return
    view.current?.scrollTo({
      type: 'item',
      id: c.sel,
      align: 'start',
      behavior: jumped.current && !reduced() ? 'smooth-auto' : 'instant',
    })
    jumped.current = true
    setLit(c.sel)
    const t = setTimeout(() => setLit(null), 1600)
    return () => clearTimeout(t)
  }, [c.seek, ready])
  // A chip's click: its file unfolded, then its card's lines, after the file's own jump above.
  const target = focus ? threads.find((x) => x.id === focus.id) : undefined,
    targetFile = target && byPath.get(target.path),
    targetOpen = !!targetFile && isOpen(targetFile)
  useEffect(() => {
    if (targetFile?.hunks && !targetOpen) setFolded((m) => new Map(m).set(targetFile.path, false))
  }, [focus?.n])
  useEffect(() => {
    if (target && ready && targetOpen)
      view.current?.scrollTo({
        type: 'line',
        id: target.path,
        ...endOf(target.range),
        align: 'center',
        behavior: 'instant',
      })
  }, [focus?.n, ready, targetOpen])
  return (
    <div className="all-changes">
      <div className="subbar">
        <span className="hstack">
          <BaseChip c={c} />
          {c.res && files.length > 0 && (
            <span className="mono">
              {tn('count.files', files.length)} · <span className="ok">+{c.sum('added')}</span>{' '}
              <span className="err">−{c.sum('removed')}</span>
            </span>
          )}
        </span>
        <span className="hstack gap-1">
          {files.length > 1 && (
            <>
              <IconButton
                icon="arrowUp"
                label={t('nav.prev')}
                onClick={() => stepFile(-1)}
              />
              <IconButton
                icon="arrowDown"
                label={t('nav.next')}
                onClick={() => stepFile(1)}
              />
              <button
                type="button"
                className="btn ghost sm"
                onClick={toggleAll}
              >
                {t(allFolded ? 'pane.unfold' : 'pane.fold')}
              </button>
            </>
          )}
          <IconButton
            icon="search"
            label={t('term.find')}
            className={findOpen ? 'on' : ''}
            onClick={() => setFindOpen((o) => !o)}
          />
          {!oneCol && (
            <Seg
              name="diffStyle"
              value={style}
              onChange={(diffStyle) => setPrefs({ diffStyle })}
              options={[
                { value: 'unified', label: t('diff.unified'), icon: 'squareEqual' },
                { value: 'split', label: t('diff.split'), icon: 'columns2' },
              ]}
            />
          )}
        </span>
      </div>
      {findOpen && (
        <div className="term-find">
          <input
            autoFocus
            className="input mono"
            value={findQ}
            aria-label={t('term.find')}
            placeholder={t('term.find')}
            onChange={(e) => {
              setFindQ(e.target.value)
              setFindAt(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setFindOpen(false)
                setFindQ('')
              } else if (e.key === 'Enter' && hits.length) {
                e.preventDefault()
                const next = (findAt + (e.shiftKey ? -1 : 1) + hits.length) % hits.length
                setFindAt(next)
                jumpFile(hits[next]!)
              }
            }}
          />
          {findQ && (
            <span className="muted mono">
              {hits.length
                ? t('term.found', { i: (findAt % hits.length) + 1, n: hits.length })
                : t('term.found', { i: 0, n: 0 })}
            </span>
          )}
          <IconButton
            icon="arrowUp"
            label={t('nav.prev')}
            disabled={!hits.length}
            onClick={() => {
              const next = (findAt - 1 + hits.length) % hits.length
              setFindAt(next)
              jumpFile(hits[next]!)
            }}
          />
          <IconButton
            icon="arrowDown"
            label={t('nav.next')}
            disabled={!hits.length}
            onClick={() => {
              const next = (findAt + 1) % hits.length
              setFindAt(next)
              jumpFile(hits[next]!)
            }}
          />
          <IconButton
            icon="x"
            label={t('settings.close')}
            onClick={() => (setFindOpen(false), setFindQ(''))}
          />
        </div>
      )}
      {c.res === null ? <Loading /> : !files.length && <Empty>{t('diff.noChanges')}</Empty>}
      <Pool>
        <CodeView
          ref={view}
          className="diff-body"
          items={items}
          options={options}
          renderCustomHeader={(it) => {
            const f = byPath.get(it.id)
            if (!f) return null
            const open = isOpen(f),
              items = () => menu.items(f),
              why = note(f)
            return (
              <div
                className={`file-hdr diff-head${f.path === c.sel ? ' sel' : ''}${f.path === lit ? ' lit' : ''}`}
                role="button"
                tabIndex={0}
                aria-expanded={f.hunks ? open : undefined}
                title={f.prev ? `${f.prev} → ${f.path}` : f.path}
                onClick={(e) => toggle(f, e?.currentTarget)}
                onKeyDown={(e) =>
                  e.target === e.currentTarget
                  && (e.key === 'Enter' || e.key === ' ')
                  && (e.preventDefault(), toggle(f, e.currentTarget))
                }
              >
                <Chev />
                <FileName
                  f={f}
                  dir
                  className="mono strong"
                >
                  {why && <span className="xs muted trunc">{why}</span>}
                </FileName>
                {menu.dots(items)}
              </div>
            )
          }}
          renderAnnotation={(a, _d, it) => lines.render(a.metadata, it.id)}
        />
      </Pool>
    </div>
  )
}

// The comment box under the lines: Esc cancels, ⌘/Ctrl+Enter comments.
function CommentBox({ path, range, acts }: { path: string; range: LineRange; acts: RefObject<Acts> }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  // after the gutter click is done with the focus (autoFocus loses it to the diff)
  useEffect(() => void setTimeout(() => ref.current?.focus()), [range.start, range.end])
  const submit = () => text.trim() && acts.current.submit({ path, range }, text)
  return (
    <div className="inline-cmt">
      <span className="meta">{rangeLabel(range)}</span>
      <textarea
        className="textarea"
        ref={ref}
        rows={3}
        value={text}
        placeholder={t('diff.commentPlaceholder')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), acts.current.close())
          else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), submit())
        }}
      />
      <div className="hrow gap-2">
        <button
          className="btn solid sm"
          disabled={!text.trim()}
          onClick={submit}
        >
          {t('file.toChat')} <kbd>{MOD}↵</kbd>
        </button>
        {acts.current.thread && (
          <button
            className="btn sm"
            disabled={!text.trim()}
            onClick={() => text.trim() && acts.current.thread!({ path, range }, text)}
          >
            {t('thread.new')}
          </button>
        )}
        <button
          className="btn ghost sm"
          onClick={() => acts.current.close()}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )
}
