/** @jsxImportSource react */
import { t } from '../i18n/index.ts'
import { AddMenu, AttChip, type useAttachments } from './attach.tsx'
import { ChipText, type TextBox } from './chip-text.tsx'
import { imeKey } from './keys.ts'
import { PlanBadge, type PlanToggle } from './perm-plan.tsx'
import { ChipView, type useQuotes } from './quote.tsx'
import type { useSlash } from './slash.tsx'
import { Icon } from './ui/icons.tsx'

// A composer, a new chat's or a chat's (the design's Command Dock): its mode glyph and text with the command menu and
// its attachments as chips in it, then the foot: the + menu, model and chips (what differs per kind) left; the key hint,
// context ring and Send (stop: a chat's Stop in its place) right. onKey runs after the command menu; true takes the key.
export function Composer({
  warn,
  strip,
  slash,
  att,
  quotes,
  input,
  text,
  setText,
  send,
  sendOff,
  sendTip,
  sending,
  sentPulse,
  why,
  rows,
  placeholder,
  onKey,
  note,
  chips,
  model,
  stop,
  plan,
  mode,
  bare,
  ctxPct,
  ctxLevel,
  ctxAt,
  ring,
  hint,
}: {
  warn?: React.ReactNode
  strip?: React.ReactNode
  slash: ReturnType<typeof useSlash>
  att: ReturnType<typeof useAttachments>
  quotes: ReturnType<typeof useQuotes>
  input: React.RefObject<TextBox | null>
  text: string
  setText: (v: string) => void
  send: () => void
  sendOff: boolean
  sendTip?: string
  sending?: boolean
  sentPulse?: boolean
  why?: string
  rows: number
  placeholder: string
  onKey?: (e: React.KeyboardEvent<TextBox>) => boolean | void
  note?: React.ReactNode
  chips: React.ReactNode
  model: React.ReactNode
  stop?: React.ReactNode
  plan?: PlanToggle // the agent has a plan mode
  mode?: 'plan' | 'shell' // tints the frame
  bare?: boolean // it may go with no text (a plan handed off)
  ctxPct?: number // 0..100 fill for the 2px top context hairline
  ctxLevel?: '' | 'warn' | 'err'
  ctxAt?: number // auto-compact threshold tick (0..100)
  ring?: React.ReactNode // the context ring, right in the foot
  hint?: string // the foot's key hint
}) {
  const glyph = mode === 'plan' ? 'P' : mode === 'shell' ? '!' : '›'
  return (
    <div className="composer">
      {warn}
      {strip}
      <div
        className={`dock-comp${mode ? ` ${mode}` : ''}${att.over ? ' drop' : ''}${sending ? ' sending' : ''}${sentPulse ? ' sent' : ''}`}
      >
        {ctxPct !== undefined && (
          <>
            <div
              className={`dock-ctx-line${ctxLevel ? ` ${ctxLevel}` : ''}`}
              style={mode ? undefined : { width: `${ctxPct}%` }} // a mode's tint spans the line (style-composer.css)
            />
            {ctxAt !== undefined && (
              <div
                className="dock-ctx-tick"
                style={{ left: `${ctxAt}%` }}
              />
            )}
          </>
        )}
        {slash.popup}
        <div className="dock-main">
          <button
            type="button"
            className="prompt-glyph"
            tabIndex={-1}
            disabled={!plan || mode === 'shell'}
            title={plan ? t(plan.on ? 'chat.planOff' : 'chat.planMode') : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => plan && mode !== 'shell' && plan.set(!plan.on)}
          >
            {glyph}
          </button>
          <ChipText
            className="dock-text"
            input={input}
            value={text}
            onChange={setText}
            tags={[...att.tags, ...quotes.tags]}
            marks={mode === 'shell' ? undefined : slash.marks} // a paired device's "!" line is a message: marked
            chip={(s, x) => {
              const a = att.byTag(s),
                c = quotes.byTag(s)
              if (c)
                return (
                  <ChipView
                    chip={c}
                    x={x}
                  />
                )
              return (
                a && (
                  <AttChip
                    name={a.name}
                    mime={a.mime}
                    bytes={a.bytes}
                    url={a.url}
                    data={a.data}
                    x={x}
                  />
                )
              )
            }}
            rows={rows}
            placeholder={placeholder}
            onCopy={att.onCopy}
            onPaste={(e) => att.onPaste(e, mode === 'shell' ? undefined : quotes.paste)} // a shell command takes text
            onSelect={slash.onSelect}
            onKeyDown={(e) => {
              if (slash.onKey(e) || onKey?.(e)) return
              if (e.key === 'Enter' && !e.shiftKey && !imeKey(e.nativeEvent)) (e.preventDefault(), send())
            }}
          />
        </div>
        {note}
        <div className="dock-foot">
          <span className="grp">
            {mode !== 'shell' && (
              <AddMenu
                add={att.add}
                plan={plan}
                refs={slash.refs}
              />
            )}
            {model}
            {plan && <PlanBadge {...plan} />}
            {chips}
          </span>
          <span className="grp">
            {hint && <span className="meta hint trunc">{hint}</span>}
            {ring}
            {sending ? (
              <button
                className="btn solid sm send-btn sending"
                disabled
                aria-busy="true"
                title={t('chat.sending')}
                aria-label={t('chat.sending')}
              >
                <span
                  className="spin"
                  aria-hidden
                />
              </button>
            ) : (
              stop || (
                <button
                  className="btn solid sm send-btn"
                  disabled={(!text.trim() && !att.atts.length && !bare) || sendOff}
                  title={sendTip ?? t('chat.send')}
                  aria-label={t('chat.send')}
                  onClick={send}
                >
                  <Icon
                    name="arrowUp"
                    size={14}
                  />
                </button>
              )
            )}
          </span>
        </div>
        {att.over && <div className="file-drop">{t('attach.drop')}</div>}
      </div>
      {why && (
        <div
          className="meta composer-why"
          role="status"
        >
          {why}
        </div>
      )}
    </div>
  )
}
