/** @jsxImportSource react */
import { t } from '../i18n/index.ts'
import { AddMenu, AttChip, type useAttachments } from './attach.tsx'
import { ChipText, type TextBox } from './chip-text.tsx'
import { imeKey } from './keys.ts'
import { PlanBadge, type PlanToggle } from './modals.tsx'
import { PasteChip, QuoteChip, type useQuotes } from './quote.tsx'
import type { useSlash } from './slash.tsx'
import { Icon } from './ui/icons.tsx'

// A composer, a new chat's or a chat's: its text with the command menu and its attachments as chips in it, then a
// row: the + menu, chips (what differs per kind), model, Send (stop: a chat's Stop in its place). onKey runs after the
// command menu; true takes the key.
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
}) {
  return (
    <div className="composer">
      {warn}
      {strip}
      <div
        className={`box${mode ? ` ${mode}` : ''}${att.over ? ' drop' : ''}${sending ? ' sending' : ''}${sentPulse ? ' sent' : ''}`}
      >
        {slash.popup}
        <ChipText
          input={input}
          value={text}
          onChange={setText}
          tags={[...att.tags, ...quotes.tags]}
          marks={mode === 'shell' ? undefined : slash.marks} // a paired device's "!" line is a message: marked
          chip={(s) => {
            const a = att.byTag(s),
              q = quotes.byTag(s),
              p = quotes.pasteByTag(s)
            if (q) return <QuoteChip text={q.text} />
            if (p) return <PasteChip text={p.text} />
            return (
              a && (
                <AttChip
                  name={a.name}
                  mime={a.mime}
                  bytes={a.bytes}
                  url={a.url}
                  data={a.data}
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
        {note}
        <div className="box-row chips">
          <AddMenu
            add={att.add}
            plan={plan}
          />
          {plan && <PlanBadge {...plan} />}
          {chips}
          <span className="grow" />
          {model}
          {sending ? (
            <button
              className="primary sm icon-only sending"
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
                className="primary sm icon-only"
                disabled={(!text.trim() && !att.atts.length) || sendOff}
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
        </div>
        {att.over && <div className="drop-zone">{t('attach.drop')}</div>}
      </div>
      {why && (
        <div
          className="dim small"
          role="status"
        >
          {why}
        </div>
      )}
    </div>
  )
}
