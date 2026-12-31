/** @jsxImportSource react */
// Agent markdown → React, from marked's lexer tokens. No HTML string is ever built: raw HTML shows as
// its text, links render only for http(s) (mailto as text: the webview has no mail handler), images become
// links (nothing remote loads). Code fences are CodeBlocks, highlighted lazily by the Shiki instance
// @pierre/diffs already ships.
import { Lexer, type MarkedToken, type Token, type Tokens } from 'marked'
import {
  Component,
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

import { fileRef, fileSpans, linkRef } from '../../client/chat/file-links.ts'
import type { LinkKind } from '../../client/links.ts'
import { itemWord } from '../../client/look.ts'
import {
  type TicketRef,
  ticketRef,
  TicketsSeen,
  ticketSpans,
  trackerLabel,
  useTicketsSeen,
} from '../../client/tickets/links.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem, Standing } from '../../protocol.ts'
import type { TicketAt } from '../../trackers/shared.ts'
import type { TabFile } from '../files/file-view.tsx'
import { MOD } from '../keys.ts'
import { copy } from '../tauri.ts'
import { Chev } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'

// How a clicked http(s) link opens, by its kind (client/links.ts); host: the one it can go through. go: the one
// open, which use-link-asks.ts swaps for its ask (Settings › Links).
// ticket: a ticket's panel in duckdock, by its ticketId (main.tsx swaps in the Work item).
// pty: a login's terminal, whose own tunnel the link goes through.
// screen: a page of the host in the workspace's screen (main.tsx); undefined: no screens here.
export const links = {
  go: (url: string, _kind: LinkKind, _host?: string, _pty?: number) => void window.open(url, '_blank', 'noopener'),
  app: (url: string) => links.go(url, 'app'),
  host: (url: string, host: string | undefined, pty?: number) => links.go(url, 'host', host, pty),
  git: (url: string, host: string | undefined) => links.go(url, 'git', host),
  ticket: (_id: string): void => {},
  screen: undefined as ((url: string) => void) | undefined,
}
export const LinkHost = createContext<string | undefined>(undefined)
// Opens a file or a published document in a main-area tab (main.tsx); none: no link (a chat of another host).
export const OpenFile = createContext<((f: TabFile) => void) | undefined>(undefined)
// A ticket key in text (DD-151, #DD-151) as its chip, where a provider knows the key (the board); null: as text.
export const TicketRefs = createContext<((key: string) => ReactNode) | undefined>(undefined)
// The factory items a ticket link's card may name the place of: the open chat's project's line (useLane's listing).
const WEB = /^https?:/i
const TicketItems = createContext<readonly Pick<FactoryItem, 'key' | 'waits' | keyof Standing>[]>([])
// Whose tickets a text's keys name (ticketIdIn): its project's origin, and the ticket that it is of.
const TicketHome = createContext<{ origin?: string | null; of?: TicketAt }>({})
const NO_ITEMS: FactoryItem[] = []
// Texts of one project: their ticket links' items, and one store subscription for them all (TicketsSeen).
export const TicketScope = ({
  items = NO_ITEMS,
  origin,
  of,
  children,
}: {
  items?: FactoryItem[]
  origin?: string | null
  of?: TicketAt
  children: ReactNode
}) => {
  const home = useMemo(() => ({ origin, of }), [origin, of?.key, of?.tracker])
  return (
    <TicketItems.Provider value={items}>
      <TicketHome.Provider value={home}>
        <TicketsSeen>{children}</TicketsSeen>
      </TicketHome.Provider>
    </TicketItems.Provider>
  )
}

// A ticket key that links (client/tickets/links.ts): mono in the accent, its tracker status's dot, a card on hover. A click
// opens its panel, ⌘-click (Ctrl elsewhere) the tracker; neither toggles the row around it (a <summary>, a tab).
function TicketLink({ raw, r }: { raw: string; r: TicketRef }) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const host = useContext(LinkHost),
    item = useContext(TicketItems).find((x) => x.key === r.key),
    x = r.ticket,
    url = x && WEB.test(x.url) ? x.url : undefined // a tracker's URL, as Link's: http(s) only
  return (
    <a
      className="tk"
      href={url ?? '#'} // none: still a link that the keys reach
      data-ticket={r.key}
      onMouseEnter={(e) => setAt(e.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => setAt(null)}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if ((e.metaKey || e.ctrlKey) && url) links.git(url, host)
        else links.ticket(r.id)
      }}
    >
      {x && <i className={`st ${x.category}`} />}
      {raw}
      {at && (
        <span
          className="tk-pop"
          role="tooltip"
          style={{ left: at.left, top: at.bottom + 4 }}
        >
          <span className="hstack gap-2">
            <b className="mono">{r.key}</b>
            {x && (
              <span className={x.category === 'started' ? 'warn' : x.category === 'done' ? 'ok' : 'muted'}>
                {x.state || t(`ticket.cat.${x.category}`)}
              </span>
            )}
            {x && <span className="muted">· {trackerLabel(x.tracker)}</span>}
          </span>
          {x && <span className="strong">{x.title}</span>}
          {item && <span className="muted">{t('ticket.link.factory', { state: itemWord(item) })}</span>}
          <span className="muted">
            {url ? t('ticket.link.tip', { mod: MOD, tracker: trackerLabel(x!.tracker) }) : t('ticket.link.open')}
          </span>
        </span>
      )}
    </a>
  )
}
// Text with its ticket keys as links: plain text (a message, a call row, a tab) or a markdown text run; a board's
// provider (TicketRefs) shows its own chips instead.
export function TicketText({ s }: { s: string }) {
  const chip = useContext(TicketRefs),
    { origin, of } = useContext(TicketHome)
  useTicketsSeen()
  return ticketSpans(s, (key) => (chip ? (chip(key) ? { key, id: key } : undefined) : ticketRef(key, origin, of))).map(
    (x, i) =>
      typeof x === 'string' ? (
        x
      ) : chip ? (
        <span key={i}>{chip(x.ref.key)}</span>
      ) : (
        <TicketLink
          key={i}
          raw={x.raw}
          r={x.ref}
        />
      ),
  )
}

// A link that opens by its kind (links): through host, the chat's (LinkHost) when not given. stop: the
// row around it does not take the click. A web link ends in ↗ and tells a screen reader that it leaves the app.
export function Link({
  href,
  title,
  kind,
  host,
  className,
  stop,
  children,
}: {
  href: string
  title?: string | null
  kind: LinkKind
  host?: string
  className?: string
  stop?: boolean
  children: ReactNode
}) {
  const url = href.trim(),
    via = useContext(LinkHost)
  if (/^mailto:/i.test(url)) return <span title={url}>{children}</span>
  if (!WEB.test(url)) return <FileLink path={linkRef(url)}>{children}</FileLink>
  return (
    <a
      className={className}
      href={url}
      title={title ?? url}
      rel="noreferrer"
      data-host={host ?? via}
      onClick={(e) => {
        e.preventDefault()
        if (stop) e.stopPropagation()
        links.go(url, kind, e.currentTarget.dataset.host)
      }}
    >
      {children}
      <span
        className="ext"
        aria-hidden="true"
      >
        ↗
      </span>
      <span className="vh">{t('link.browser')}</span>
    </a>
  )
}

// A link that acts inside duckdock; the row around it does not take the click.
export const ActLink = ({
  act,
  className,
  title,
  children,
}: {
  act: () => void
  className?: string
  title?: string
  children: ReactNode
}) => (
  <a
    className={className}
    href="#"
    title={title}
    onClick={(e) => (e.preventDefault(), e.stopPropagation(), act())}
  >
    {children}
  </a>
)

// A path (fileRef, linkRef) that opens its file; as it is where none opens (OpenFile).
export function FileLink({ path, children }: { path: string | undefined; children: ReactNode }) {
  const open = useContext(OpenFile)
  return open && path ? (
    <ActLink
      className="file-ref"
      title={path}
      act={() => open({ path })}
    >
      {children}
    </ActLink>
  ) : (
    children
  )
}

// Plain text with its paths as links (a card's question, command, reason).
export const PathText = ({ s }: { s: string }) =>
  fileSpans(s).map((x, i) =>
    typeof x === 'string' ? (
      x
    ) : (
      <FileLink
        key={i}
        path={x.path}
      >
        {x.raw}
      </FileLink>
    ),
  )

// An artifact's original (a Claude Doc it is a copy of): a link the chat gave, opened as any (openLinks, its host).
export const OriginalLink = ({ url }: { url: string }) => (
  <Link
    href={url}
    kind="host"
    className="art-orig"
  >
    {t('chat.artifactOriginal')}
  </Link>
)

// Entities in text become their characters, as text (React escapes them again); code keeps them as typed.
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }
const decode = (s: string) =>
  s.replace(
    /&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi,
    (m, name?: string, dec?: string, hex?: string) => {
      if (name) return ENT[name.toLowerCase()] ?? m
      const c = dec ? +dec : parseInt(hex!, 16)
      return c > 0 && c <= 0x10ffff && (c < 0xd800 || c > 0xdfff) ? String.fromCodePoint(c) : m
    },
  )

// Past this nesting the rest shows as its source (indented lists still reach ~250 levels under LIMIT.text).
const DEPTH = 32
const raw = (ts: Token[]) => ts.map((x) => x.raw).join('')

// refs: ticket keys may become chips (not inside a link: a button in an <a>).
function inline(ts: Token[] | undefined, d = 0, refs = true): ReactNode {
  if (ts && d > DEPTH) return raw(ts)
  return (ts as MarkedToken[] | undefined)?.map((x, i) => {
    const k = x as Tokens.Generic
    switch (x.type) {
      case 'text':
        return x.tokens ? (
          <span key={i}>{inline(x.tokens, d + 1, refs)}</span>
        ) : refs && /[A-Z]-\d/.test(x.text) ? (
          <TicketText
            key={i}
            s={decode(x.text)}
          />
        ) : (
          decode(x.text)
        )
      case 'escape':
        return x.text
      case 'strong':
        return <strong key={i}>{inline(x.tokens, d + 1, refs)}</strong>
      case 'em':
        return <em key={i}>{inline(x.tokens, d + 1, refs)}</em>
      case 'del':
        return <del key={i}>{inline(x.tokens, d + 1, refs)}</del>
      case 'codespan':
        // A URL written as code (agents quote them so) still opens; not inside a link (refs false).
        return refs && WEB.test(x.text) && !/\s/.test(x.text) ? (
          <Link
            key={i}
            kind="host"
            href={x.text}
          >
            <code>{x.text}</code>
          </Link>
        ) : refs ? (
          <FileLink
            key={i}
            path={fileRef(x.text)}
          >
            <code>{x.text}</code>
          </FileLink>
        ) : (
          <code key={i}>{x.text}</code>
        )
      case 'br':
        return <br key={i} />
      case 'link':
        return (
          <Link
            key={i}
            kind="host"
            href={x.href}
            title={x.title}
          >
            {inline(x.tokens, d + 1, false)}
          </Link>
        )
      case 'image':
        return (
          <Link
            key={i}
            kind="host"
            href={x.href}
            title={x.title}
          >
            {x.text || x.href}
          </Link>
        )
      case 'checkbox':
        return (
          <input
            className="cb"
            key={i}
            type="checkbox"
            checked={x.checked}
            disabled
            readOnly
          />
        )
      case 'html':
        return x.text
      default:
        return k.tokens ? <span key={i}>{inline(k.tokens, d + 1, refs)}</span> : k.raw
    }
  })
}

// A table's text starts at the left, numbers may end at the right: centred, a wide column loses its text off a phone's edges.
const RIGHT = { textAlign: 'right' } as const
function blocks(ts: Token[], d = 0): ReactNode {
  if (d > DEPTH)
    return (
      <p
        key="raw"
        className="md-raw"
      >
        {raw(ts)}
      </p>
    )
  return (ts as MarkedToken[]).map((x, i) => {
    switch (x.type) {
      case 'space':
      case 'def':
        return null
      case 'paragraph':
        return <p key={i}>{inline(x.tokens, d)}</p>
      case 'text':
        return <p key={i}>{x.tokens ? inline(x.tokens, d) : decode(x.text)}</p>
      case 'heading': {
        const H = `h${Math.min(6, Math.max(1, x.depth))}` as 'h1'
        return <H key={i}>{inline(x.tokens, d)}</H>
      }
      case 'code':
        return (
          <CodeBlock
            key={i}
            code={x.text}
            lang={x.lang?.split(/\s/)[0] ?? ''}
          />
        )
      case 'blockquote':
        return (
          <blockquote
            key={i}
            className="quote"
          >
            {blocks(x.tokens, d + 1)}
          </blockquote>
        )
      case 'hr':
        return <hr key={i} />
      case 'html':
        return (
          <p
            key={i}
            className="md-raw"
          >
            {x.text}
          </p>
        )
      case 'list': {
        const L = x.ordered ? 'ol' : 'ul'
        return (
          <L
            key={i}
            start={x.ordered && x.start !== '' && x.start !== 1 ? x.start : undefined}
          >
            {x.items.map((it, j) => (
              <li
                key={j}
                className={it.task ? 'task' : undefined}
              >
                {item(it, d + 1)}
              </li>
            ))}
          </L>
        )
      }
      case 'table':
        return (
          <div
            key={i}
            className="scroll-box"
          >
            <table className="table">
              <thead>
                <tr>
                  {x.header.map((c, j) => (
                    <th
                      key={j}
                      style={c.align === 'right' ? RIGHT : undefined}
                    >
                      {inline(c.tokens, d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {x.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, n) => (
                      <td
                        key={n}
                        style={c.align === 'right' ? RIGHT : undefined}
                      >
                        {inline(c.tokens, d)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      default:
        return <p key={i}>{(x as Token).raw}</p>
    }
  })
}

// A tight item's text sits inline; a loose one (or one with nested blocks) keeps its paragraphs.
function item(it: Tokens.ListItem, d: number): ReactNode {
  return it.tokens.map((x, i) =>
    x.type === 'checkbox' ? (
      <input
        className="cb"
        key={i}
        type="checkbox"
        checked={x.checked}
        disabled
        readOnly
      />
    ) : x.type === 'text' && !it.loose ? (
      <span key={i}>{x.tokens ? inline(x.tokens, d) : decode(x.text)}</span>
    ) : (
      blocks([x], d)
    ),
  )
}

// marked 17's inline scan is super-linear in the delimiters of one run ("![a](" ×1000 takes seconds) and
// lexing runs during render. So: block-lex, then inline-lex each run only within a per-run cap and a
// shared n² budget (measured ≲ 80 ms in all); a run past either stays plain text. Block lexing is
// quadratic in markers nested on one line ("- " ×20000 takes seconds), so those are refused upfront.
// null: show the source.
const LIMIT = { text: 64_000, run: 300, budget: 1_000_000 }
const DELIMS = /[[\]()!*_~`<\\]/g
const DEEP = new RegExp(`^(?:[ \\t]*(?:>|(?:[-*+]|\\d{1,9}[.)])(?=[ \\t]|$))){${DEPTH + 1}}`, 'm')
function lex(text: string): Token[] | null {
  if (text.length > LIMIT.text || DEEP.test(text)) return null
  try {
    const l = new Lexer()
    l.blockTokens(text.replace(/\r\n|\r/g, '\n'), l.tokens)
    let budget = LIMIT.budget
    for (const { src, tokens } of l.inlineQueue) {
      const n = src.match(DELIMS)?.length ?? 0
      if (n > LIMIT.run || (budget -= n * n) < 0) tokens.push({ type: 'text', raw: src, text: src })
      else l.inlineTokens(src, tokens)
    }
    return l.tokens
  } catch {
    return null // a stack overflow in marked's own recursion
  }
}

const plain = (text: string) => (
  <div className="prose">
    <p className="md-raw">{text}</p>
  </div>
)

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <Fallback text={text}>
      <Prose text={text} />
    </Fallback>
  )
})
function Prose({ text }: { text: string }) {
  const tokens = useMemo(() => lex(text), [text])
  return tokens ? <div className="prose">{blocks(tokens)}</div> : plain(text)
}

// Text the agent is still writing: it grows ~10 times a second. Blocks before the last two are final, so they lex and
// render once and keep their elements; each chunk lexes only from there on. Text that does not extend the last one
// (cut at LIVE_CAP, replaced) starts again. A reference definition ([r]: url) links blocks before it, so text with one
// lexes whole each time, as Markdown does.
export function LiveMarkdown({ text }: { text: string }) {
  return (
    <Fallback text={text}>
      <LiveProse text={text} />
    </Fallback>
  )
}
function LiveProse({ text }: { text: string }) {
  return liveProse(useRef<Live>({ head: '', done: [] }).current, text)
}
// head: the text of the final blocks, done: their elements. Exported for its test: no DOM keeps a ref there.
export type Live = { head: string; done: ReactNode[] }
const DEF = /^ {0,3}\[[^\]\n]+\]:/m
export function liveProse(k: Live, text: string) {
  const all = text.replace(/\r\n|\r/g, '\n') // as lex reads it, so the kept blocks' raw text matches it
  if (all.length > LIMIT.text || DEEP.test(all)) return plain(text) // lex's own refusal, on the whole text
  if (!all.startsWith(k.head)) ((k.head = ''), (k.done = []))
  if (DEF.test(all)) {
    ;((k.head = ''), (k.done = []))
    const whole = lex(all)
    return whole ? <div className="prose">{blocks(whole)}</div> : plain(text)
  }
  const src = all.slice(k.head.length),
    tokens = lex(src)
  if (!tokens) return plain(text)
  const cut = Math.max(0, tokens.length - 2),
    raw = tokens
      .slice(0, cut)
      .map((x) => x.raw)
      .join('')
  let rest = tokens
  if (cut && src.startsWith(raw)) {
    k.done = [...k.done, <Fragment key={k.done.length}>{blocks(tokens.slice(0, cut))}</Fragment>]
    k.head += raw
    rest = tokens.slice(cut)
  }
  return (
    <div className="prose">
      {k.done}
      <Fragment key="tail">{blocks(rest)}</Fragment>
    </div>
  )
}

// A render that still throws shows the source instead of unmounting the app; new text tries again.
class Fallback extends Component<{ text: string; children: ReactNode }, { failed: boolean; text: string }> {
  override state = { failed: false, text: this.props.text }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  static getDerivedStateFromProps(p: { text: string }, s: { text: string }) {
    return p.text === s.text ? null : { failed: false, text: p.text }
  }
  override render() {
    return this.state.failed ? plain(this.props.text) : this.props.children
  }
}

type Line = { content: string; htmlStyle?: Record<string, string> }[]
// Pierre uses the same punctuation grey in both themes. Resolve its palette against the chat surface.
const syntax = new Map(
  Object.entries({
    '#636363': 'fg-muted',
    '#199F43': 'ok',
    '#5ECC71': 'ok',
    '#D5512F': 'err',
    '#FF855E': 'err',
    '#D32A61': 'err',
    '#FF678D': 'err',
    '#A631BE': 'syntax-keyword',
    '#D568EA': 'syntax-keyword',
    '#693ACF': 'syntax-call',
    '#9D6AFB': 'syntax-call',
    '#08C0EF': 'syntax-op',
    '#1CA1C7': 'syntax-op',
    '#D5901C': 'warn',
    '#D47628': 'accent-text',
  }),
)
const MAX = { lines: 1500, bytes: 100_000 }
async function highlight(code: string, lang: string): Promise<Line[]> {
  const { getSharedHighlighter } = await import('@pierre/diffs')
  const h = await getSharedHighlighter({ themes: ['pierre-light', 'pierre-dark'], langs: [lang as never] })
  // defaultColor false: each token carries --shiki-light/--shiki-dark; prose CSS picks one per scheme
  const lines = h.codeToTokens(code, {
    lang: lang as never,
    themes: { light: 'pierre-light', dark: 'pierre-dark' },
    defaultColor: false,
  }).tokens
  for (const line of lines)
    for (const { htmlStyle } of line) {
      if (!htmlStyle) continue
      for (const key of ['--shiki-light', '--shiki-dark']) {
        const token = syntax.get(htmlStyle[key] ?? '')
        if (token) htmlStyle[key] = `var(--${token})`
      }
    }
  return lines
}

// Highlights run one per task, so a chat opening with many code blocks never tokenizes them all in one long task
// (measured: 16 blocks of 120 lines, ~0.9 s of long tasks after the first paint). ponytail: one huge block is still
// one task; a worker if that shows.
const jobs: (() => Promise<unknown>)[] = []
let pumping = false
function queueHighlight(job: () => Promise<unknown>) {
  jobs.push(job)
  if (pumping) return
  pumping = true
  void (async () => {
    while (jobs.length) {
      await new Promise((r) => setTimeout(r, 0))
      await jobs.shift()!().catch(() => {})
    }
    pumping = false
  })()
}

// Plain at once; highlighted once on screen (not in a folded row or far up the transcript) when the lazy chunk and the
// language load (skipped for no/unknown lang or a huge block). While the code streams in, highlighting waits for a
// 300 ms pause and the last highlight stays, with the newer tail plain.
// A long block shows its first lines, cut, and a button opens it in full: the chat reads on without a scroll inside a
// scroll.
const CUT_LINES = 12
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [hl, setHl] = useState<{ code: string; lines: Line[] } | null>(null)
  const [full, setFull] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const diff = lang === 'diff'
  const folded = diff && collapsed
  const long = code.split('\n').length > CUT_LINES
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!lang || code.length > MAX.bytes || code.split('\n').length > MAX.lines) return
    let live = true,
      seen: IntersectionObserver | undefined
    const go = () =>
      queueHighlight(async () => {
        const lines = live && (await highlight(code, lang))
        if (lines && live) setHl({ code, lines })
      })
    const timer = setTimeout(() => {
      if (typeof IntersectionObserver === 'undefined' || !el.current) return go()
      seen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (seen!.disconnect(), go()), {
        rootMargin: '400px',
      })
      seen.observe(el.current)
    }, 300)
    return () => (clearTimeout(timer), seen?.disconnect(), void (live = false))
  }, [code, lang])
  const lines = hl && code.startsWith(hl.code) ? hl.lines : null
  return (
    <div
      className={`output${long ? (full ? ' full' : ' cut') : ''}`}
      ref={el}
    >
      <div className="output-head">
        {diff ? (
          <button
            className="btn ghost sm"
            type="button"
            aria-expanded={!folded}
            onClick={() => setCollapsed((x) => !x)}
          >
            <Chev />
            {lang}
          </button>
        ) : (
          <span>{lang}</span>
        )}
        <IconButton
          icon="copy"
          label={t('chat.copy')}
          onClick={() => copy(code)}
        />
      </div>
      <pre hidden={folded}>
        {lines ? (
          <>
            {lines.map((l, i) => (
              <span key={i}>
                {l.map((s, j) => (
                  <span
                    key={j}
                    style={s.htmlStyle as React.CSSProperties}
                  >
                    {s.content}
                  </span>
                ))}
                {i < lines.length - 1 && '\n'}
              </span>
            ))}
            {code.slice(hl!.code.length)}
          </>
        ) : (
          code
        )}
      </pre>
      {long && !full && !folded && (
        <button
          type="button"
          className="btn ghost sm output-all"
          onClick={() => setFull(true)}
        >
          {t('md.showAll')}
        </button>
      )}
    </div>
  )
}
