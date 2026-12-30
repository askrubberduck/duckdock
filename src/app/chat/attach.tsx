/** @jsxImportSource react */
// Images and files: chips in the composer's text (paste, drop, the + menu) and in a sent message's (loaded
// through session.image and session.file). An attachment stands in the text as its tag (client/chat/tags.ts).
import { Fragment, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'

import type { takenBack } from '../../client/chat/attach.ts'
import type { LocalAtt } from '../../client/chat/clip-files.ts'
import { bigPaste, finderMatches, type MsgSeg, msgSegs } from '../../client/chat/quotes.ts'
import { freeN, kept, replaceAttachmentTags, type Seg, segments, tag } from '../../client/chat/tags.ts'
import { type Att, attOf } from '../../client/domains/composer.ts'
import { imgExt, kb } from '../../client/format.ts'
import { newId } from '../../client/journal.ts'
import { notify } from '../../client/notices.ts'
import { composerOf, putComposer, useComposerSlot } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import {
  cleanFileName,
  type FileRef,
  IMAGE_MIMES,
  type ImageMime,
  type ImageRef,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
} from '../../protocol.ts'
import type { ClipboardFiles } from '../../schema/client.ts'
import { imeKey, MAC } from '../keys.ts'
import { macClipboard } from '../tauri.ts'
import { Icon, type IconName } from '../ui/icons.tsx'
import { Popover } from '../ui/menu.tsx'
import { InBody } from '../ui/ui.tsx'
import { pastedText, type TextBox } from './chip-text.tsx'
import type { PlanToggle } from './perm-plan.tsx'
import { ChipView } from './quote.tsx'
import { RefRow, type useSlash } from './slash.tsx'

// What session.send and session.create take of them.
export const sendable = (atts: Att[]) => ({
  images: atts.flatMap((a) => (a.mime ? [{ mime: a.mime, data: a.data, name: a.name, n: a.n }] : [])),
  files: atts.flatMap((a) => (a.mime ? [] : [{ name: a.name, data: a.data, n: a.n }])),
})

// Reads what hostd takes: an image the agents take as an image, anything else as a file (n: 0, numbered when
// placed); why: what it skipped. files is copied before the first await: the file input's reset (Attach) empties
// WebKit's FileList in place (FileInputType::setValue), which left one image of several.
export async function readAttachments(files: Iterable<File>) {
  const list = [...files],
    out: Att[] = []
  let why = ''
  for (const f0 of list) {
    const f = (await asJpeg(f0)) ?? f0
    const pic = IMAGE_MIMES.includes(f.type as ImageMime) && f.size <= MAX_IMAGE_BYTES
    const name = cleanFileName(f.name || 'image.png') // a pasted screenshot may have none
    if (f.size > MAX_FILE_BYTES) why = t('attach.big', { name: f.name, mb: MAX_FILE_BYTES >> 20 })
    else {
      // a folder dropped with the files does not read: said, the rest still come
      const data = await f.arrayBuffer().then(
        (b) => new Uint8Array(b).toBase64(),
        () => null,
      )
      if (data === null) why = t('attach.unreadable', { name: f.name })
      else
        out.push(
          pic
            ? { mime: f.type as ImageMime, data, name, bytes: f.size, n: 0, url: `data:${f.type};base64,${data}` }
            : { data, name, bytes: f.size, n: 0 },
        )
    }
  }
  return { out, why }
}
// A picture the agents would not take (over MAX_IMAGE_BYTES, or a type they lack: HEIC) as a JPEG within it, its
// longest side at most JPEG_SIDE; null: no need, or the browser cannot draw it (it goes as a file).
const JPEG_SIDE = 2576
async function asJpeg(f: File): Promise<File | null> {
  if (!f.type.startsWith('image/') || (IMAGE_MIMES.includes(f.type as ImageMime) && f.size <= MAX_IMAGE_BYTES))
    return null
  try {
    const bmp = await createImageBitmap(f)
    const k = Math.min(1, JPEG_SIDE / Math.max(bmp.width, bmp.height))
    const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k))
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    bmp.close()
    for (const quality of [0.85, 0.7, 0.5]) {
      const b = await c.convertToBlob({ type: 'image/jpeg', quality })
      if (b.size <= MAX_IMAGE_BYTES)
        return new File([b], (f.name || 'image').replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' })
    }
  } catch {} // not drawable here
  return null
}
const DRAFT_COPY = 'application/x-duckdock-draft'
type DraftCopy = { marker: string; text: string; atts: Att[] }

// The user message last copied here (its button, or a selection in it): the text as copied and the files it tags. The
// clipboard holds the text alone; a paste of that same text attaches the files again.
type Copied = { s: string; images?: ImageRef[]; files?: FileRef[]; f: LoadImage; file?: LoadFile }
let copied: Copied | DraftCopy | null = null
export const remember = (c: Copied) => void (copied = c)
type Ref = Exclude<Seg, string>
// The refs the copied text tags, once each in order; wrap puts their new tags where the old ones stand.
export function copiedRefs(c: Copied) {
  const { segs } = segments(c.s, c.images, c.files)
  const refs = [...new Set(segs.filter((x): x is Ref => typeof x !== 'string'))]
  const wrap = (tags: string[]) => segs.map((x) => (typeof x === 'string' ? x : tags[refs.indexOf(x)])).join('')
  return { c, refs, wrap }
}
// The refs' bytes read back from the host, one at a time, as the composer holds them.
export async function reread(c: Copied, refs: Ref[]) {
  const out: Att[] = []
  for (const x of refs)
    if ('image' in x) {
      const { mime, id, bytes } = x.image
      const { data } = await c.f(id)
      out.push({ mime, data, name: x.image.name ?? 'image.png', bytes, n: 0, url: `data:${mime};base64,${data}` })
    } else {
      if (!c.file) throw new Error(t('attach.unreadable', { name: x.file.name }))
      const b = await new Blob((await c.file(x.file.id)) as BlobPart[]).arrayBuffer()
      out.push({ name: x.file.name, data: new Uint8Array(b).toBase64(), bytes: x.file.bytes, n: 0 })
    }
  return out
}
// The files a paste carries: WebKit puts a screenshot or a copied image in items only, files left empty.
export const pastedFiles = (d: DataTransfer) => {
  const fs = [...d.files]
  return fs.length ? fs : [...d.items].flatMap((i) => (i.kind === 'file' ? (i.getAsFile() ?? []) : []))
}

const NONE: Att[] = []
// The chat k's attachments, those its text still tags (atts); add reads files and puts their tags at the cursor, or
// at the draft's end with no composer. Files dragged over the window go to k (over: one is above it); none while k
// is undefined (no chat, or not the chat view).
export function useAttachments(
  k: string | undefined,
  readDraft: (key: string) => string,
  input: RefObject<TextBox | null>,
  append: (k: string, s: string) => void,
  clip?: (selection: ClipboardFiles) => Promise<{ atts: LocalAtt[]; why: string }>,
) {
  const mine = useComposerSlot(k).atts ?? NONE // client/domains/composer.ts: every composer of k sees them
  const [over, setOver] = useState(false)
  const now = useRef({ k })
  now.current = { k }
  // Files read, each put at the cursor as its tag.
  const add = async (files: Iterable<File>, to = now.current.k) => {
    const { out, why } = await readAttachments(files)
    if (why) notify(why)
    place(to, out)
  }
  // to: the chat they were added in, even if another is open once they are read. wrap: the text that carries their
  // new tags, else the tags alone.
  function place(to: string | undefined, out: Att[], wrap?: (tags: string[]) => string, source = '') {
    if (!to || !out.length) return
    let n = Math.max(0, ...(composerOf(to).atts ?? []).map((a) => a.n))
    const reserved = readDraft(to) + source
    const placed = out.map((a) => ({ ...a, n: (n = freeN(n + 1, reserved)) }))
    putComposer(to, (s) => ({ ...s, atts: [...(s.atts ?? []), ...placed] }))
    insert(to, wrap ? wrap(placed.map(tag)) : placed.map(tag).join(' ') + ' ')
  }
  // s at the cursor of the chat to, or at its draft's end when another is open.
  const insert = (to: string | undefined, s: string) =>
    now.current.k === to && input.current ? input.current.insert(s) : to && append(to, s)
  useEffect(() => {
    if (!k) return
    let depth = 0 // dragenter and dragleave fire for each element on the way
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => files(e) && (depth++, setOver(true))
    const leave = (e: DragEvent) => files(e) && --depth <= 0 && ((depth = 0), setOver(false))
    const over_ = (e: DragEvent) => files(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      depth = 0
      setOver(false)
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      void add(e.dataTransfer.files)
    }
    const on = { dragenter: enter, dragleave: leave, dragover: over_, drop } as const
    for (const [n, f] of Object.entries(on)) window.addEventListener(n, f as EventListener)
    return () => {
      for (const [n, f] of Object.entries(on)) window.removeEventListener(n, f as EventListener)
    }
  }, [k])
  const onCopy = (e: React.ClipboardEvent, text: string) => {
    const atts = kept(text, mine)
    if (!atts.length) return
    const marker = newId()
    copied = { marker, text, atts }
    e.preventDefault()
    if (macClipboard) {
      // WebKit writes a canceled copy event only when its DataTransfer has data.
      void macClipboard
        .write(
          text,
          marker,
          atts.flatMap((a) => (a.mime ? [[a.mime, a.data]] : [])),
        )
        .catch((err) => notify(String(err), 'error'))
    } else {
      e.clipboardData.setData('text/plain', text)
      e.clipboardData.setData(DRAFT_COPY, marker)
    }
  }
  // WebKit can omit files from a Finder paste, or give only their names as text. Prefer the complete list from AppKit.
  const onPaste = (e: React.ClipboardEvent, big?: (s: string) => void) => {
    if (!k) return
    const fs = pastedFiles(e.clipboardData)
    const s = pastedText(e.clipboardData)
    const marker = e.clipboardData.getData(DRAFT_COPY)
    const to = k
    const copy = copied
    e.preventDefault()
    const finish = async (token: string | null, selection?: ClipboardFiles) => {
      if (copy && 'marker' in copy && copy.marker === token) {
        return place(to, copy.atts, (tags) => replaceAttachmentTags(s, copy.atts, tags), s)
      }
      if (clip && selection) {
        const result = await clip(selection).catch(() => null)
        if (result?.why) notify(result.why)
        if (result?.atts.length)
          return place(
            to,
            result.atts.map((a) => attOf(a, 0)),
          )
        if (result?.why) return
      }
      if (fs.length) return add(fs, to)
      const again = s && copy && 's' in copy && copy.s === s ? copiedRefs(copy) : null
      if (again?.refs.length) {
        try {
          return place(to, await reread(again.c, again.refs), again.wrap, s)
        } catch (err) {
          notify((err as Error).message, 'error')
          return void insert(to, s)
        }
      }
      const normalized = s.replaceAll('\r\n', '\n')
      if (big && to && now.current.k === to && bigPaste(normalized)) return big(normalized)
      if (s) insert(to, s)
    }
    if (marker) void finish(marker)
    else if (macClipboard)
      void macClipboard.read().then(
        ([token, names, change]) => finish(token, finderMatches(s, fs, names) ? { names, change } : undefined),
        () => finish(null),
      )
    else {
      const selection =
        !fs.length && s && s.length <= 4096 && !s.includes('\n') && !bigPaste(s) ? { names: s.split('\r') } : undefined
      void finish(null, selection)
    }
  }
  return {
    // as of now: an act reads them, and the field, which re-renders with the text
    get atts() {
      return kept(k ? readDraft(k) : '', mine)
    },
    add,
    onCopy,
    onPaste,
    over,
    byTag: (s: string) => mine.find((a) => tag(a) === s),
    tags: mine.map(tag),
    clear: (to = k) => to && putComposer(to, (s) => (s.atts ? { ...s, atts: undefined } : s)),
    // A queued message taken back (client/chat/attach.ts takenBack): write puts its text at once, its tags numbered free;
    // each file joins as read gives it. read's answer: how many did not come.
    putBack: (
      to: string,
      b: ReturnType<typeof takenBack>,
      write: (text: string) => void,
      read: (got: (i: number, a: LocalAtt) => void) => Promise<number>,
    ) => {
      let n = Math.max(0, ...(composerOf(to).atts ?? []).map((a) => a.n))
      const draft = readDraft(to)
      const ns = b.refs.map(() => (n = freeN(n + 1, draft)))
      write(b.text(ns))
      return read((i, a) => putComposer(to, (s) => ({ ...s, atts: [...(s.atts ?? []), attOf(a, ns[i]!)] })))
    },
    restore: (xs: Att[], to = k) => {
      if (!to) return
      const draft = readDraft(to)
      putComposer(to, (s) => (kept(draft, s.atts ?? []).length ? s : { ...s, atts: xs.length ? xs : undefined }))
    },
  }
}

// The paperclip: pick files to attach.
// The composer's + menu: plan mode, where the agent has one (⇧Tab in the composer flips it too), and attach.
// The dock's + (the design's insert menu): a search over what a tag may name (a chat's composer: refs), its files, then
// its chats and tickets; plan mode where the agent has it; then picking files or images. A pick goes in as a tag.
export function AddMenu({
  add,
  plan,
  refs,
}: {
  add: (fs: Iterable<File>) => unknown
  plan?: PlanToggle
  refs?: NonNullable<ReturnType<typeof useSlash>['refs']>
}) {
  const el = useRef<HTMLInputElement>(null)
  const [at, setAt] = useState<DOMRect | null>(null)
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const show = (r: DOMRect | null) => (setAt(r), setQ(''), setIdx(0), refs?.open(!!r))
  const found = at && refs ? refs.find(q) : [],
    n = q ? 8 : 4 // each group's rows: a few until a search narrows them
  const files = found.filter((m) => m.group === 'files').slice(0, n),
    rest = found.filter((m) => m.group !== 'files').slice(0, n)
  // the rows in order, each with its act: the keys move over them as the mouse does
  const rows: { key: string; act: () => void; node: ReactNode; on?: boolean; head?: string; sep?: boolean }[] = [
    ...files.map((m, i) => ({
      key: m.insert,
      act: () => refs!.put(m),
      node: <RefRow m={m} />,
      head: i === 0 ? t('mention.files') : undefined,
    })),
    ...rest.map((m, i) => ({
      key: m.insert,
      act: () => refs!.put(m),
      node: <RefRow m={m} />,
      head: i === 0 ? t('mention.chatsTickets') : undefined,
      sep: i === 0 && files.length > 0,
    })),
    ...(plan
      ? [
          {
            key: 'plan',
            act: () => plan.set(!plan.on),
            on: plan.on,
            sep: found.length > 0,
            node: (
              <>
                <span className="hstack">
                  <span className="att-ic">
                    <Icon
                      name="listChecks"
                      size={12}
                    />
                  </span>
                  <span title={t('chat.planTip')}>{t('chat.planMode')}</span>
                </span>
                <kbd>⇧Tab</kbd>
              </>
            ),
          },
        ]
      : []),
    {
      key: 'pick',
      act: () => el.current?.click(),
      sep: found.length > 0 || !!plan,
      node: (
        <>
          <span
            className="hstack"
            title={t('attach.add')}
          >
            <span className="att-ic">
              <Icon
                name="image"
                size={12}
              />
            </span>
            <span>{t('composer.pickFile')}</span>
          </span>
          <span className="meta">{`${MAC ? '⌘' : 'Ctrl+'}V`}</span>
        </>
      ),
    },
  ]
  const go = (i: number) => {
    const r = rows[i]
    if (!r) return
    show(null)
    r.act()
  }
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        title={t('composer.add')}
        aria-label={t('composer.add')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => show(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        <Icon
          name="plus"
          size={14}
        />
      </button>
      {at && (
        <Popover
          anchor={at}
          side="up"
          close={() => show(null)}
          className="menu add-menu"
          role="dialog"
          aria-label={t('composer.add')}
        >
          {refs && (
            <div className="menu-search">
              <input
                className="input"
                autoFocus
                value={q}
                placeholder={t('composer.addSearch')}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => (setQ(e.target.value), setIdx(0))}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
                    (e.preventDefault(), setIdx((idx + (e.key === 'ArrowUp' ? rows.length - 1 : 1)) % rows.length))
                  else if (e.key === 'Enter' && !imeKey(e.nativeEvent)) (e.preventDefault(), go(idx))
                }}
              />
            </div>
          )}
          {rows.map((r, i) => (
            <Fragment key={r.key}>
              {r.sep && <div className="mi-sep" />}
              {r.head && <div className="rail-lbl">{r.head}</div>}
              <div
                role="menuitem"
                tabIndex={refs ? -1 : 0}
                className={`mi${r.on ? ' on' : ''}${i === idx ? ' is-hover' : ''}`}
                onMouseMove={() => i !== idx && setIdx(i)}
                onClick={() => go(i)}
                onKeyDown={(e) => e.key === 'Enter' && go(i)}
              >
                {r.node}
              </div>
            </Fragment>
          ))}
        </Popover>
      )}
      <input
        ref={el}
        type="file"
        multiple
        hidden
        onChange={(e) => (void add(e.target.files ?? []), (e.target.value = ''))}
      />
    </>
  )
}

const CODE =
  /\.(json|jsonc|ya?ml|toml|ini|xml|csv|tsv|sql|[cm]?[jt]sx?|py|rb|rs|go|java|kts?|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|bash|lua|html?|css|scss|md|txt|log|env|diff|patch)$/i
const kindOf = (name: string, mime?: string): { icon: IconName; label: string } =>
  mime
    ? { icon: 'image', label: imgExt(mime).toUpperCase() }
    : {
        icon: CODE.test(name) ? 'braces' : 'file',
        label: /\.([^.]{1,8})$/.exec(name)?.[1]?.toUpperCase() ?? t('attach.file'),
      }
// The first lines of a text file's base64 head; none for binary bytes.
function headOf(data?: string) {
  if (!data) return ''
  const b = Uint8Array.fromBase64(data.slice(0, 1200)) // whole 4-character groups: 900 bytes
  if (b.includes(0)) return ''
  return new TextDecoder('utf-8', { fatal: false }).decode(b).split('\n').slice(0, 5).join('\n')
}

// A picture over the whole window; a click or Esc closes it.
function Lightbox({ url, label, close }: { url: string; label: string; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    ref.current!.focus()
    // prevented: the propagation stops short of main.tsx's Esc guard, and the desktop would leave full screen
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), e.preventDefault(), close())
    window.addEventListener('keydown', esc, true)
    return () => (window.removeEventListener('keydown', esc, true), prev?.focus())
  }, [])
  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      ref={ref}
      onClick={close}
    >
      <img
        src={url}
        alt={label}
      />
    </div>
  )
}

// An attachment as a chip: its kind's icon and its name. Over it, a card: the picture (url, else asked of image when
// first wanted), or a file's kind, size and first lines. A click opens a picture big, or saves a sent file.
export function AttChip({
  name,
  mime,
  bytes,
  url,
  image,
  data,
  save,
  tag,
  x,
}: {
  x?: ReactNode // in the composer: its remove button
  name: string
  mime?: string
  bytes?: number // none: not known here
  url?: string // a pending image's own
  image?: () => { v: Promise<string>; release: () => void } // a sent one's, loaded on first hover or click
  data?: string // a pending file's bytes (base64): its first lines
  save?: () => void
  tag?: string // a sent one's tag in its message: a copy of the text takes it instead of the name
}) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const [big, setBig] = useState(false)
  const [loaded, setLoaded] = useState<string | null>(null)
  const held = useRef<{ release: () => void } | null>(null)
  useEffect(() => () => held.current?.release(), [])
  const want = () => {
    if (!image || held.current) return
    const h = image()
    held.current = h
    h.v.then(setLoaded, () => (h.release(), (held.current = null))) // the next hover or click asks again
  }
  const src = url ?? loaded
  const k = kindOf(name, mime)
  const size = bytes === undefined ? '' : kb(bytes)
  const meta = size ? `${k.label} · ${size}` : k.label
  const head = at && !mime ? headOf(data) : ''
  const up = at && at.top > window.innerHeight / 2
  const acts = !!(mime || save)
  const label = `${name} · ${meta}`
  const peek = (el: Element) => (setAt(el.getBoundingClientRect()), want())
  const body = (
    <>
      {mime && src ? (
        <span className="att-thumb">
          <img
            src={src}
            alt=""
          />
        </span>
      ) : (
        <span className="att-ic">
          <Icon
            name={k.icon}
            size={12}
          />
        </span>
      )}
      <span className="trunc mono">{name}</span>
      {mime && x && <span className="meta">{size}</span>}
    </>
  )
  return (
    <>
      <span
        className={`inline-att${mime ? ' img' : ''}${acts ? ' act hit' : ''}`}
        data-tag={tag}
        title={acts ? undefined : label}
        onMouseEnter={(e) => peek(e.currentTarget)}
        onMouseLeave={() => setAt(null)}
        onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
      >
        {acts ? (
          <button
            type="button"
            className="att-open hit-main"
            aria-label={t(mime ? 'attach.open' : 'attach.save', { name, meta })}
            onFocus={(e) => peek(e.currentTarget.parentElement ?? e.currentTarget)}
            onBlur={() => setAt(null)}
            onClick={() => (mime ? (want(), setBig(true), setAt(null)) : save?.())}
          >
            {body}
          </button>
        ) : (
          body
        )}
        {x}
      </span>
      {at && !big && (
        <InBody>
          <span
            className={`att-peek${mime ? '' : ' file'}`}
            style={{
              left: Math.max(8, Math.min(at.left, window.innerWidth - 296)),
              ...(up ? { bottom: window.innerHeight - at.top + 6 } : { top: at.bottom + 6 }),
            }}
          >
            {mime
              && (src ? (
                <img
                  src={src}
                  alt={name}
                />
              ) : (
                <span className="pic-wait" />
              ))}
            <span className="meta">
              <b className="trunc">{name}</b>
              <span>{save ? `${meta} · ${t('attach.clickSave')}` : meta}</span>
            </span>
            {head && <pre>{head}</pre>}
          </span>
        </InBody>
      )}
      {big && src && (
        <Lightbox
          url={src}
          label={name}
          close={() => setBig(false)}
        />
      )}
    </>
  )
}

// The newest max entries by key; a get makes one the newest, and the oldest go through evict.
function lru<V>(max: number, evict: (v: V) => void) {
  const m = new Map<string, V>()
  return {
    get(k: string) {
      const v = m.get(k)
      if (v !== undefined) (m.delete(k), m.set(k, v))
      return v
    },
    set(k: string, v: V) {
      m.delete(k)
      m.set(k, v)
      for (const [old, x] of m) {
        if (m.size <= max) break
        m.delete(old)
        evict(x)
      }
    },
    delete: (k: string) => void m.delete(k),
  }
}

// Values shared by key: use() makes one once and hands it out with its release. The newest max stay cached; one
// pushed out is freed when its last user releases it (at once when nobody uses it).
export function shared<V>(max: number, free: (v: V) => void) {
  type E = { v: V; users: number; out: boolean }
  const done = (e: E) => void (e.out && !e.users && free(e.v))
  const m = lru<E>(max, (e) => ((e.out = true), done(e)))
  return {
    use(k: string, make: () => V) {
      let e = m.get(k)
      if (!e) m.set(k, (e = { v: make(), users: 0, out: false }))
      const it = e
      it.users++
      let gone = false
      return { v: it.v, release: () => void (!gone && ((gone = true), it.users--, done(it))) }
    },
    forget: (k: string) => m.delete(k),
  }
}

// One session.image at a time (each answer is up to ~7 MB on the wire), the last 20 kept as object URLs; one pushed
// out is revoked once no chip (or its lightbox) shows it.
export type LoadImage = (id: string) => Promise<{ mime: string; data: string }>
const images = shared<Promise<string>>(20, (p) => void p.then(URL.revokeObjectURL, () => {}))
let line: Promise<unknown> = Promise.resolve()
const load = (k: string, f: LoadImage, id: string) =>
  images.use(k, () => {
    const p = line
      .then(() => f(id))
      .then((r) => URL.createObjectURL(new Blob([Uint8Array.fromBase64(r.data)], { type: r.mime })))
    line = p.catch(() => {})
    p.catch(() => images.forget(k)) // a later use asks again
    return p
  })

export type LoadFile = (id: string) => Promise<Uint8Array[]>
// Saves a sent file through the browser's download.
const saveFile = (f: LoadFile, x: FileRef) =>
  void f(x.id).then(
    (parts) => {
      const url = URL.createObjectURL(new Blob(parts as BlobPart[]))
      const a = document.createElement('a')
      a.href = url
      a.download = x.name
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), Duration.Minute)
    },
    (e: Error) => notify(e.message, 'error'),
  )

// An image of a chat's message shown elsewhere, as its chip.
export const SentImage = ({ k, id, name, f }: { k: string; id: string; name: string; f: LoadImage }) => (
  <AttChip
    name={name}
    mime="image/jpeg"
    image={() => load(`${k}/${id}`, f, id)}
  />
)

// A sent attachment's chip; k: the chat's key.
const sentChip = (k: string, x: { image: ImageRef } | { file: FileRef }, f: LoadImage, file?: LoadFile, i = 0) =>
  'image' in x ? (
    <AttChip
      key={`${x.image.id}-${i}`}
      name={x.image.name ?? t('attach.image')}
      mime={x.image.mime}
      bytes={x.image.bytes}
      image={() => load(`${k}/${x.image.id}`, f, x.image.id)}
      {...(x.image.n && { tag: tag({ n: x.image.n, mime: x.image.mime }) })}
    />
  ) : (
    <AttChip
      key={`${x.file.id}-${i}`}
      name={x.file.name}
      bytes={x.file.bytes}
      {...(file && { save: () => saveFile(file, x.file) })}
      {...(x.file.n && { tag: tag({ n: x.file.n }) })}
    />
  )

// A user message's text with its attachments as chips where their tags stand; those no tag names (a message from
// claude.ai) as a row above it. text: how the plain parts render. A long paste is a chip a click opens below it.
export function MsgText({
  k,
  s,
  images,
  files,
  f,
  file,
  text,
}: {
  k: string
  s: string
  images?: ImageRef[]
  files?: FileRef[]
  f: LoadImage
  file?: LoadFile
  text: (s: string) => ReactNode
}) {
  const { segs: tagged, rest } = segments(s, images, files)
  const segs = tagged.flatMap((x): (Seg | MsgSeg)[] => (typeof x === 'string' ? msgSegs(x) : [x])) // quotes (chat/sel-pop.tsx) and pastes as chips too
  const [open, setOpen] = useState(new Set<number>())
  const flip = (i: number) =>
    setOpen((o) => {
      const n = new Set(o)
      if (!n.delete(i)) n.add(i)
      return n
    })
  const extra = [...rest.images.map((image) => ({ image })), ...rest.files.map((file) => ({ file }))]
  const chips = segs.some((x) => typeof x !== 'string')
  // A selection inside the text copies each chip as its tag, and the files go with it (remember).
  const onCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const r = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null
    if (!r || !e.currentTarget.contains(r.commonAncestorContainer)) return
    const box = document.createElement('div')
    box.append(r.cloneContents())
    for (const el of box.querySelectorAll<HTMLElement>('[data-tag]')) el.replaceWith(el.dataset.tag ?? '')
    const copy = box.textContent ?? ''
    e.preventDefault()
    e.clipboardData.setData('text/plain', copy)
    remember({ s: copy, images, files, f, file })
  }
  return (
    <>
      {extra.length > 0 && <div className="att-row">{extra.map((x, i) => sentChip(k, x, f, file, i))}</div>}
      {segs.length > 0
        && (chips ? (
          <div
            className="user-msg"
            onCopy={onCopy}
          >
            {segs.map((x, i) =>
              typeof x === 'string' ? (
                <span key={i}>{x}</span>
              ) : 'kind' in x ? (
                <span
                  key={i}
                  className="quote-line"
                >
                  <ChipView
                    chip={x}
                    on={open.has(i)}
                    flip={() => flip(i)}
                  />
                  {x.kind === 'paste' && open.has(i) && <pre className="log paste-body">{x.text}</pre>}
                </span>
              ) : (
                sentChip(k, x, f, file, i)
              ),
            )}
          </div>
        ) : (
          <div className="user-msg">{text(s)}</div>
        ))}
    </>
  )
}
