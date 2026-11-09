/** @jsxImportSource react */
// Images in the composer (paste, drop, the paperclip) and in the transcript (loaded through session.image).
import { useEffect, useRef, useState } from 'react'

import { imgExt as ext, kb, notify } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import {
  IMAGE_MIMES,
  type ImageInput,
  type ImageMime,
  type ImageRef,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
} from '../protocol.ts'
import type { PlanToggle } from './modals.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

export type Att = ImageInput & { name: string; bytes: number; url: string }
// Pending attachments by chat key: an image only ever goes with the chat it was added in.
type AttsByChat = ReadonlyMap<string, Att[]>
export const attsPut = (m: AttsByChat, k: string, xs: Att[]): AttsByChat =>
  new Map(m).set(k, [...(m.get(k) ?? []), ...xs].slice(0, MAX_IMAGES))
export const attsDrop = (m: AttsByChat, k: string, i?: number): AttsByChat => {
  const n = new Map(m)
  const xs = (m.get(k) ?? []).filter((_, j) => i !== undefined && j !== i)
  return xs.length ? n.set(k, xs) : (n.delete(k), n)
}

// Reads the images hostd takes, room of them at most; why: what it skipped. files is copied before the first await:
// the file input's reset (AddMenu) empties WebKit's FileList in place (FileInputType::setValue), which left one image
// of several.
export async function readImages(files: Iterable<File>, room: number) {
  const list = [...files],
    out: Att[] = []
  let why = ''
  for (const f of list) {
    if (!IMAGE_MIMES.includes(f.type as ImageMime)) why = t('attach.type', { name: f.name })
    else if (f.size > MAX_IMAGE_BYTES) why = t('attach.big', { name: f.name, mb: MAX_IMAGE_BYTES >> 20 })
    else if (out.length >= room) why = t('attach.many', { n: MAX_IMAGES })
    else {
      const data = new Uint8Array(await f.arrayBuffer()).toBase64()
      out.push({ mime: f.type as ImageMime, data, name: f.name, bytes: f.size, url: `data:${f.type};base64,${data}` })
    }
  }
  return { out, why }
}

// The chat k's pending attachments; add checks hostd's limits first and says what it skipped. Images dropped
// anywhere on the window go to k; none while k is undefined (no chat, or not the chat view).
export function useAttachments(k: string | undefined) {
  const [all, setAll] = useState<AttsByChat>(new Map())
  const atts = (k && all.get(k)) || []
  const ref = useRef(all)
  ref.current = all
  async function add(files: Iterable<File>) {
    if (!k) return
    const to = k // the chat it was added in, even if another is open once the files are read
    const { out, why } = await readImages(files, MAX_IMAGES - (ref.current.get(to)?.length ?? 0))
    if (why) notify(why)
    if (out.length) setAll((m) => attsPut(m, to, out))
  }
  useEffect(() => {
    if (!k) return
    const over = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && e.preventDefault()
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      void add(e.dataTransfer.files)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => (window.removeEventListener('dragover', over), window.removeEventListener('drop', drop))
  }, [k])
  // ⌘V: images on the clipboard are attached; text pastes as usual.
  const onPaste = (e: React.ClipboardEvent) => {
    const fs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (!fs.length) return
    e.preventDefault()
    void add(fs)
  }
  return {
    atts,
    add,
    onPaste,
    clear: () => k && setAll((m) => attsDrop(m, k)),
    remove: (i: number) => k && setAll((m) => attsDrop(m, k, i)),
  }
}

// The composer's + menu: attach images, plan mode (where the agent has one; ⇧Tab in the composer flips it too).
export function AddMenu({ add, plan }: { add: (fs: Iterable<File>) => unknown; plan?: PlanToggle }) {
  const el = useRef<HTMLInputElement>(null)
  return (
    <>
      <MenuButton
        className="x"
        label={t('composer.add')}
        items={() => [
          ...(plan
            ? [
                {
                  label: t('chat.planMode'),
                  title: t('chat.planTip'),
                  glyph: (
                    <Icon
                      name="listChecks"
                      size={14}
                    />
                  ),
                  kbd: '⇧Tab',
                  checked: plan.on,
                  disabled: plan.lock && plan.on,
                  act: () => plan.set(!plan.on),
                },
              ]
            : []),
          {
            label: t('composer.attach'),
            title: t('attach.add'),
            glyph: (
              <Icon
                name="paperclip"
                size={14}
              />
            ),
            act: () => el.current?.click(),
          },
        ]}
      >
        <Icon
          name="plus"
          size={14}
        />
      </MenuButton>
      <input
        ref={el}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => (void add(e.target.files ?? []), (e.target.value = ''))}
      />
    </>
  )
}

export const Pending = ({ atts, remove }: { atts: Att[]; remove: (i: number) => void }) =>
  !atts.length ? null : (
    <div className="thumbs">
      {atts.map((a, i) => (
        <span
          key={i}
          className="thumb"
          title={`${a.name} · ${ext(a.mime)} · ${kb(a.bytes)}`}
        >
          <img
            src={a.url}
            alt={a.name}
          />
          <IconButton
            icon="x"
            className="rm"
            label={t('attach.remove')}
            onClick={() => remove(i)}
          />
        </span>
      ))}
    </div>
  )

// The newest max entries by key; a get makes one the newest, and the oldest go through evict.
export function lru<V>(max: number, evict: (v: V) => void) {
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
// out is revoked once no thumbnail (or its lightbox) shows it.
export type LoadImage = (id: string) => Promise<{ mime: string; data: string }>
const images = shared<Promise<string>>(20, (p) => void p.then(URL.revokeObjectURL, () => {}))
let line: Promise<unknown> = Promise.resolve()
const load = (k: string, f: LoadImage, id: string) =>
  images.use(k, () => {
    const p = line
      .then(() => f(id))
      .then((r) =>
        URL.createObjectURL(new Blob([Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))], { type: r.mime })),
      )
    line = p.catch(() => {})
    p.catch(() => images.forget(k)) // a later mount asks again
    return p
  })

function Thumb({ k, x, f }: { k: string; x: ImageRef; f: LoadImage }) {
  const [url, setUrl] = useState<string | null>(null)
  const [big, setBig] = useState(false)
  useEffect(() => {
    let live = true
    const img = load(`${k}/${x.id}`, f, x.id)
    img.v.then(
      (u) => live && setUrl(u),
      () => {},
    )
    return () => ((live = false), img.release())
  }, [k, x.id])
  const label = `${ext(x.mime)} · ${kb(x.bytes)}`
  return (
    <>
      <button
        className="thumb"
        title={label}
        onClick={() => url && setBig(true)}
      >
        {url ? (
          <img
            src={url}
            alt={label}
          />
        ) : (
          <span className="dim small">{label}</span>
        )}
      </button>
      {big && url && (
        <div
          className="lightbox"
          onClick={() => setBig(false)}
        >
          <img
            src={url}
            alt={label}
          />
        </div>
      )}
    </>
  )
}

// A user message's images; k: the chat's key.
export const Thumbs = ({ k, images, f }: { k: string; images?: ImageRef[]; f: LoadImage }) =>
  !images?.length ? null : (
    <div className="thumbs">
      {images.map((x) => (
        <Thumb
          key={x.id}
          k={k}
          x={x}
          f={f}
        />
      ))}
    </div>
  )
