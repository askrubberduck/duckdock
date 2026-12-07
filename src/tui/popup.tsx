import { type ReactNode } from 'react'

import { useTick } from '../client/clock.ts'
import { TRUST_LOOK } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { type Project, type SettingsView, TRUST_MODES } from '../protocol.ts'
import { type Cell, type Item, FILL_MS, LOG_CPS } from './items/pop.ts'
import { choiceLine, cut, cutStart, spinFrame, width, windowStart } from './keys.ts'
import { bg, Click, C, Elapsed, mark, textRow } from './views.tsx'

export interface Field {
  key: string
  label: string
  choices?: string[] // cycled with left/right
  names?: Record<string, string> // a choice's shown word, where it is not its value
  shown?: string // read-only text; enter opens a menu for it
  node?: (focused: boolean) => ReactNode // its own editor in place of the one-line input (rows tall)
  rows?: number
}

// width: the popup's inside; a choices row too wide for it shows a window around the pick (keys.ts choiceLine).
export function Form({
  fields,
  values,
  focus,
  width,
  onInput,
  onSubmit,
  pick,
}: {
  fields: Field[]
  width: number
  values: Record<string, string>
  focus: number
  onInput: (k: string, v: string) => void
  onSubmit: (k: string, v: string) => void
  pick: (i: number) => void
}) {
  const lw = Math.max(...fields.map((f) => f.label.length)) + 3
  return (
    <box
      flexDirection="column"
      flexGrow={1}
    >
      {fields.map((f, i) => (
        <Click
          key={f.key}
          height={f.rows ?? 1}
          flexShrink={1}
          click={() => pick(i)}
        >
          <text
            fg={i === focus ? C.accentText : C.dim}
            width={lw}
            flexShrink={0}
            wrapMode="none"
          >
            {i === focus ? '›' : ' '} {f.label}
          </text>
          {f.node ? (
            f.node(i === focus)
          ) : f.shown !== undefined ? (
            <text
              fg={C.text}
              wrapMode="none"
            >
              {f.shown}
              {i === focus ? (
                <span fg={C.dim}>
                  {'  '}
                  {t('tui.enterOpen')}
                </span>
              ) : null}
            </text>
          ) : f.choices ? (
            <text
              fg={C.text}
              wrapMode="none"
            >
              {choiceLine(f.choices, values[f.key], width - lw, f.names)}
            </text>
          ) : (
            <input
              focused={i === focus}
              value={values[f.key] ?? ''}
              flexGrow={1}
              onInput={(v) => onInput(f.key, v)}
              onSubmit={(v: unknown) => onSubmit(f.key, v as string)}
            />
          )}
        </Click>
      ))}
    </box>
  )
}

export function Trust({ p, v }: { p: Project; v: SettingsView | null }) {
  const tr = v?.trust
  return (
    <box
      flexDirection="column"
      flexGrow={1}
    >
      <text
        flexShrink={0}
        fg={C[TRUST_LOOK[p.trustColor].role]}
      >
        {TRUST_LOOK[p.trustColor].glyph} {t(`trust.${p.trustColor}`)}
      </text>
      {TRUST_MODES.map((m) => (
        <text
          key={m}
          flexShrink={0}
          fg={m === p.trustMode ? C.accentText : C.dim}
        >
          {m === p.trustMode ? '›' : ' '} {t(`trust.mode.${m}`)} <span fg={C.dim}>{t(`settings.project.${m}`)}</span>
        </text>
      ))}
      {v ? (
        <>
          <text
            flexShrink={0}
            marginTop={1}
            fg={C.text}
          >
            {v.source ?? t('settings.project.none')}
            {tr ? ` · ${t(`settings.project.state.${tr.state}`)}` : ''}
            {tr?.hash ? ` · ${tr.hash.slice(0, 12)}` : ''}
          </text>
          {v.error ? (
            <text
              flexShrink={0}
              fg={C.err}
            >
              {v.error}
            </text>
          ) : null}
          {v.warning ? (
            <text
              flexShrink={0}
              fg={C.warn}
            >
              {v.warning}
            </text>
          ) : null}
          {p.trustMode === 'unsafe' && v.fileText !== undefined ? (
            <text
              flexShrink={0}
              fg={C.err}
            >
              {t('settings.project.unsafeIgnored')}
            </text>
          ) : null}
          <box
            border
            borderColor={C.dim}
            flexGrow={1}
          >
            <scrollbox flexGrow={1}>
              <text
                flexShrink={0}
                fg={v.fileText === undefined ? C.dim : C.text}
              >
                {v.fileText ?? t('settings.project.noFile')}
              </text>
            </scrollbox>
          </box>
        </>
      ) : (
        <text
          flexShrink={0}
          fg={C.dim}
        >
          …
        </text>
      )}
    </box>
  )
}

// The one popup frame (menu, confirm, form, tasks): centred over everything, esc closes.
export function Popup({
  title,
  cols,
  rows,
  height,
  width = 100,
  hint,
  border = C.accent,
  z = 10,
  children,
}: {
  title: string
  cols: number
  rows: number
  height: number
  width?: number
  hint: string
  border?: string
  z?: number // over another popup: higher
  children: ReactNode
}) {
  const w = Math.max(3, Math.min(cols - 4, width))
  const h = Math.max(3, Math.min(rows - 2, height))
  return (
    <box
      position="absolute"
      left={Math.max(0, Math.floor((cols - w) / 2))}
      top={Math.max(0, Math.floor((rows - h) / 2))}
      width={w}
      height={h}
      zIndex={z}
      border
      borderColor={border}
      backgroundColor={C.bg}
      title={title.includes(' › ') ? cutStart(title, w - 4) : cut(title, w - 4)}
      flexDirection="column"
    >
      <box
        flexDirection="column"
        flexGrow={1}
      >
        {children}
      </box>
      <text
        fg={C.dim}
        flexShrink={0}
        wrapMode="none"
      >
        {cut(hint, w - 2)}
      </text>
    </box>
  )
}

// A timed cell (DD-130, DD-133, DD-142): 'type' types in at STEP_CPS from its at, 'log' at LOG_CPS, the rest blank
// till then; 'fill' fills in over FILL_MS from its at, the rest ·; 'till' shows till its at, then blank; 'lit' flashes
// (bold, on the selection's ground) till its at. live: one of l's still moves (its drawer calls useTick).
const STEP_CPS = 70
type Timed = [string, string, 'type' | 'log' | 'fill' | 'till' | 'lit', number]
const isSince = (c: Cell): c is [string, string, 'since', number, boolean?] => c !== 'spin' && c[2] === 'since'
const isTimed = (c: Cell): c is Timed => c !== 'spin' && typeof c[3] === 'number' && !isSince(c)
// its first n columns, padded with pad to its width
const cols = (text: string, n: number, pad: string) => {
  let out = '',
    w = 0
  for (const { segment } of graphemes.segment(text)) {
    const g = width(segment)
    if (w + g > n) break
    out += segment
    w += g
  }
  return out + pad.repeat(Math.max(0, width(text) - w))
}
const graphemes = new Intl.Segmenter()
// a typing cell's text as it stands at now, in columns (as its drawer measures it)
const typed = (c: Exclude<Cell, 'spin'>, now = Date.now()) => {
  if (!isTimed(c) || c[2] === 'lit') return c[0]
  const [text, , kind, at] = c
  if (kind === 'till') return now < at ? text : ' '.repeat(width(text))
  const n = Math.floor(
    kind === 'fill'
      ? ((now - at) / FILL_MS) * width(text)
      : ((now - at) * (kind === 'log' ? LOG_CPS : STEP_CPS)) / 1000,
  )
  return n >= width(text) ? text : cols(text, Math.max(0, n), kind === 'fill' ? '·' : ' ')
}
const lit = (c: Cell, now = Date.now()) => isTimed(c) && c[2] === 'lit' && now < c[3]
// a till cell lives while it shows; another while it still types in or flashes
export const live = (l: Cell[], now = Date.now()) =>
  l.some((c) => c !== 'spin' && (isTimed(c) && c[2] === 'till' ? now < c[3] : typed(c, now) !== c[0] || lit(c, now)))
// Coloured segments as spans; 'spin' draws the shared ticker's frame (its drawer calls useTick).
export const spans = (l: Cell[]) =>
  l.map((s, n) =>
    s === 'spin' ? (
      <span
        key={n}
        fg={C.ok}
      >
        {spinFrame()}
      </span>
    ) : isSince(s) ? (
      <span
        key={n}
        fg={s[1]}
      >
        {s[0]}
        <Elapsed
          from={s[3]}
          whole={s[4]}
        />
      </span>
    ) : (
      <span
        key={n}
        fg={s[2] === 'rev' ? C.bg : s[1]}
        bg={s[2] === 'rev' ? s[1] : lit(s) ? C.selBg : undefined}
      >
        {s[2] === 'b' || s[2] === 'rev' || lit(s) ? <b>{s[0]}</b> : typed(s)}
      </span>
    ),
  )
// A row of coloured segments (spans).
export const segsText = (l: Cell[], pre = '', key?: number) => (
  <text
    key={key}
    height={1}
    flexShrink={0}
    wrapMode="none"
  >
    {pre}
    {spans(l)}
  </text>
)

// The rows of items shown in height with the selection in view. An item with lines takes as many rows: the window
// counts rows, and shows whole items from the one its start falls in. from, to: their rows (1-based), of: all.
function menuWindow(items: { lines?: Cell[][] }[], idx: number, height: number) {
  const tall = (n: number) => items[n]?.lines?.length ?? 1
  let total = 0
  const tops = items.map((_, n) => ((total += tall(n)), total - tall(n)))
  const from = windowStart(tops[idx] ?? 0, total, height),
    first = tops.findIndex((x) => x >= from),
    shown: number[] = []
  let used = 0
  for (let n = first < 0 ? Math.max(0, idx) : Math.min(first, Math.max(0, idx)); n < items.length; used += tall(n++)) {
    if (used && used + tall(n) > height) break
    shown.push(n)
  }
  const top = tops[shown[0] ?? 0] ?? 0
  return { shown, from: top + 1, to: top + used, of: total }
}

// Menu body: a filter (or path) line (none: noFilter), then the matching items with the selection in view (menuWindow).
export function MenuList({
  q,
  items,
  idx,
  height,
  prompt = '/',
  noFilter,
  pick,
}: {
  q: string
  items: Pick<Item, 'left' | 'right' | 'fg' | 'glyph' | 'lines' | 'elapsedFrom'>[]
  idx: number
  height: number
  prompt?: string
  noFilter?: boolean
  pick: (i: number) => void
}) {
  const { shown } = menuWindow(items, idx, height)
  useTick(shown.some((n) => items[n]!.lines?.some((l) => l.includes('spin') || live(l))))
  return (
    <>
      {!noFilter && (
        <text
          fg={q ? C.text : C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {prompt} {q}
        </text>
      )}
      {items.length ? (
        shown.map((n) => {
          const it = items[n]!,
            on = n === idx
          return (
            <Click
              key={n}
              flexDirection="column"
              click={() => pick(n)}
            >
              {it.lines ? (
                <box
                  flexDirection="column"
                  flexShrink={0}
                  backgroundColor={bg(on, true)}
                >
                  {it.lines.map((l, k) =>
                    segsText(
                      [...(!k && it.glyph ? [[`${it.glyph[0]} `, it.glyph[1]] satisfies Cell] : []), ...l],
                      k ? (it.glyph ? '    ' : '  ') : `${mark(on)} `,
                      k,
                    ),
                  )}
                </box>
              ) : (
                textRow(
                  String(n),
                  it.left,
                  it.elapsedFrom === undefined ? it.right : <Elapsed from={it.elapsedFrom} />,
                  it.fg,
                  it.glyph,
                ).node(on, true)
              )}
            </Click>
          )
        })
      ) : (
        <text
          fg={C.dim}
          flexShrink={0}
        >
          {t('tui.nothing')}
        </text>
      )}
    </>
  )
}
