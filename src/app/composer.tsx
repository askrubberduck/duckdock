/** @jsxImportSource react */
import { t } from '../i18n/index.ts'
import { AddMenu, Pending, type useAttachments } from './attach.tsx'
import { imeKey } from './keys.ts'
import { PlanBadge, type PlanToggle } from './modals.tsx'
import type { useSlash } from './slash.tsx'
import { Icon } from './ui/icons.tsx'

// A composer, a new chat's or a chat's: its text with the command menu and images, then a row: attach, chips (what
// differs per kind), model, Send (stop: a chat's Stop in its place). onKey runs after the command menu;
// true takes the key.
export function Composer({
  warn,
  strip,
  slash,
  att,
  input,
  text,
  setText,
  send,
  sendOff,
  sendTip,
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
  input: React.RefObject<HTMLTextAreaElement | null>
  text: string
  setText: (v: string) => void
  send: () => void
  sendOff: boolean
  sendTip?: string
  why?: string
  rows: number
  placeholder: string
  onKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean | void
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
      <div className={mode ? `box ${mode}` : 'box'}>
        {slash.popup}
        <Pending
          atts={att.atts}
          remove={att.remove}
        />
        <textarea
          ref={input}
          rows={Math.max(rows, Math.min(12, text.split('\n').length))}
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onPaste={att.onPaste}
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
          {stop || (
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
          )}
        </div>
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
