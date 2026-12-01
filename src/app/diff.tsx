/** @jsxImportSource react */
// The main area's All changes view (lazy chunk: @pierre/diffs + shiki are big), over the panel's model (changes.tsx):
// every file's diff under a sticky header that folds it; the file picked (the panel's list) is scrolled to. A gutter "+"
// (or a drag over it, or line numbers picked then "+") opens a comment box under the lines; its text goes to the chat's
// draft (main.tsx, under this view).
// @pierre/diffs' CodeView owns the list: it sizes every file from its line counts before rendering any, renders only
// what is on screen, keeps the headers sticky and scrolls to a file with its own spring (and keeps it there while
// files above it are measured).
import { parsePatchFiles, type FileDiffMetadata } from '@pierre/diffs'
import { CodeView, type CodeViewDiffItem, type CodeViewHandle, WorkerPoolContext } from '@pierre/diffs/react'
import { getOrCreateWorkerPoolSingleton } from '@pierre/diffs/worker'
// shiki in workers: a file coming on screen is highlighted off the main thread, so a scroll does not stall on it (the
// pool falls back to the main thread if its workers fail to start)
// @ts-expect-error: a file import is its URL (bun), not the module the package types
import worker from '@pierre/diffs/worker/worker-portable.js' with { type: 'file' }
import { type ReactNode, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

import { type ChangedFile, fileNote as note } from '../client/changes.ts'
import { t, tn } from '../i18n/index.ts'
import { BaseChip, type Changes, FileName, type LineRange, rangeLabel } from './changes.tsx'
import { MOD } from './keys.ts'
import { usePhone } from './phone.tsx'
import { prefs, reduced, setPrefs } from './prefs.ts'
import { Chev } from './ui/icons.tsx'
import { type MenuItems, Seg } from './ui/menu.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

// ponytail: a file this big starts folded, so one generated file does not stall the view; unfold renders it (one
// hostd cut, DiffStat.cut, has only its note to show and starts open).
const BIG = 1500
// The header's height (style.css .diff-head): CodeView lays every file out from it before one is on screen.
const HEAD = 24
export type Box = { path: string; range: LineRange }
// thread: a second send, to a thread on the file (an artifact's, code-file.tsx)
export interface Acts {
  open: (b: Box) => void
  close: () => void
  submit: (b: Box, text: string) => void
  thread?: (b: Box, text: string) => void
}
const CHANGE = { A: 'new', D: 'deleted', M: 'change', R: 'rename-pure' } as const
export const THEME = { dark: 'pierre-dark', light: 'pierre-light' } as const
// The window's background, not the theme's (the theme sets these on :host in an earlier layer).
export const CSS = ':host { --diffs-light-bg: var(--bg); --diffs-dark-bg: var(--bg); }'

// The one worker pool, for the app's life. The library's provider ends it with its last user, so each file opened
// alone started the workers and loaded shiki again: seconds before its highlight. No window (a server render): none.
export const Pool = ({ children }: { children: ReactNode }) => (
  <WorkerPoolContext.Provider
    value={
      typeof window === 'undefined'
        ? undefined
        : getOrCreateWorkerPoolSingleton({
            poolOptions: { workerFactory: () => new Worker(worker as string), poolSize: 2 },
            highlighterOptions: { theme: THEME },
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

// comment: a comment's text for the file's lines, appended to the chat's draft; none: no gutter "+" (the factory card's).
export default function ChangesView({
  c,
  menu,
  comment,
}: {
  c: Changes
  menu: { dots: (items: () => MenuItems) => React.ReactNode; items: (f: ChangedFile) => MenuItems }
  comment?: (path: string, r: LineRange, text: string) => void
}) {
  const [folded, setFolded] = useState<Map<string, boolean>>(new Map()) // by path; unset: BIG files only
  const [box, setBox] = useState<Box | null>(null)
  const [lit, setLit] = useState<string | null>(null) // the header just scrolled to: it flashes
  const view = useRef<CodeViewHandle<undefined, undefined>>(null)
  const jumped = useRef(false) // the first jump is instant: the view just opened
  const phone = usePhone(),
    style = phone ? 'unified' : (prefs().diffStyle ?? 'unified') // a phone has no room for two sides
  const acts = useRef<Acts>(null!)
  acts.current = {
    open: setBox,
    close: () => setBox(null),
    submit: (b, text) => (comment?.(b.path, b.range, text), setBox(null)),
  }
  const { files, order } = c
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files])
  // A file's diff keeps its object while its patch and the diff's trees stay: CodeView holds an expanded file's whole
  // text on that object, so a refresh while the agent edits other files leaves it expanded.
  const sides = c.res?.sides,
    trees = sides ? `${sides.from}:${sides.to}` : ''
  const made = useRef(new Map<string, { patch: string; trees: string; d: FileDiffMetadata }>())
  const diffs = useMemo(() => {
    const next = new Map(
      files.map((f) => {
        const was = made.current.get(f.path)
        return [
          f.path,
          was && was.patch === f.patch && was.trees === trees ? was : { patch: f.patch, trees, d: toDiff(f) },
        ]
      }),
    )
    made.current = next
    return new Map([...next].map(([path, x]) => [path, x.d]))
  }, [files, trees])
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
  // CodeView takes an item again only when its version moves: a new diff, a fold, the comment box.
  const vers = useRef(new Map<string, { k: unknown[]; v: number }>())
  const ver = (id: string, k: unknown[]) => {
    const o = vers.current.get(id)
    if (o && o.k.every((x, i) => x === k[i])) return o.v
    const v = (o?.v ?? 0) + 1
    return (vers.current.set(id, { k, v }), v)
  }
  const items = order.map((i): CodeViewDiffItem<undefined> => {
    const f = files[i]!,
      fileDiff = diffs.get(f.path)!,
      collapsed = !isOpen(f),
      b = box?.path === f.path ? box.range : null
    const annotations = b
      ? [
          {
            side: b.endSide ?? b.side ?? 'additions',
            lineNumber: b.endSide ? b.end : Math.max(b.start, b.end),
          } as const,
        ]
      : []
    return {
      id: f.path,
      type: 'diff',
      fileDiff,
      collapsed,
      annotations,
      version: ver(f.path, [fileDiff, collapsed, b]),
    }
  })
  // The lines around a change (file-view.html 4): both sides' text, read at a file's first expand. A diff without its
  // trees (DiffSides: hostd outside git, the mock) or a side that is binary or too large does not expand.
  const blob = useRef(c.blob)
  blob.current = c.blob
  const options = useMemo(
    () =>
      ({
        ...(sides && {
          expansionLineCount: 20,
          loadDiffFiles: async (d: FileDiffMetadata) => {
            const was = d.prevName ?? d.name
            const [a, b] = await Promise.all([blob.current(sides.from, was), blob.current(sides.to, d.name)])
            if (a.text === null || b.text === null) throw new Error(`${d.name}: too large or binary to expand`)
            return { oldFile: { name: was, contents: a.text }, newFile: { name: d.name, contents: b.text } }
          },
        }),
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
  return (
    <div className="all-changes">
      <div className="changes-tools">
        <BaseChip c={c} />
        {c.res && files.length > 0 && (
          <span className="dim small">
            {tn('diff.files', files.length)} <span className="add">+{c.sum('added')}</span>{' '}
            <span className="del">−{c.sum('removed')}</span>
          </span>
        )}
        <span className="grow" />
        {!phone && (
          <Seg
            name="diffStyle"
            value={style}
            onChange={(diffStyle) => setPrefs({ diffStyle })}
            options={[
              { value: 'unified', label: t('diff.unified') },
              { value: 'split', label: t('diff.split') },
            ]}
          />
        )}
      </div>
      {c.res === null ? <Empty>{t('common.loading')}</Empty> : !files.length && <Empty>{t('diff.noChanges')}</Empty>}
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
                className={`row diff-head${f.path === c.sel ? ' sel' : ''}${f.path === lit ? ' lit' : ''}`}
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
                />
                {why && <span className="note dim small trunc">{why}</span>}
                {c.revertable(f) && (
                  <IconButton
                    icon="undo"
                    className="revert"
                    label={t('diff.revertTip')}
                    onClick={(e) => (e.stopPropagation(), c.revert(f))}
                  />
                )}
                {menu.dots(items)}
              </div>
            )
          }}
          renderAnnotation={(_a, _d, it) =>
            box?.path === it.id && (
              <CommentBox
                path={box.path}
                range={box.range}
                acts={acts}
              />
            )
          }
        />
      </Pool>
    </div>
  )
}

// The comment box under the lines: Esc cancels, ⌘/Ctrl+Enter comments (send: the button's name, the diff's Comment).
export function CommentBox({
  path,
  range,
  acts,
  send,
}: {
  path: string
  range: LineRange
  acts: RefObject<Acts>
  send?: string
}) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  // after the gutter click is done with the focus (autoFocus loses it to the diff)
  useEffect(() => void setTimeout(() => ref.current?.focus()), [range.start, range.end])
  const submit = () => text.trim() && acts.current.submit({ path, range }, text)
  return (
    <div className="comment-box">
      <div className="dim small">{rangeLabel(range)}</div>
      <textarea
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
      <div className="actions">
        <button
          className="sm"
          onClick={() => acts.current.close()}
        >
          {t('common.cancel')}
        </button>
        {acts.current.thread && (
          <button
            className="sm"
            disabled={!text.trim()}
            onClick={() => text.trim() && acts.current.thread!({ path, range }, text)}
          >
            {t('thread.new')}
          </button>
        )}
        <button
          className="primary sm"
          disabled={!text.trim()}
          onClick={submit}
        >
          {send ?? t('diff.comment')} <kbd>{MOD}↵</kbd>
        </button>
      </div>
    </div>
  )
}
