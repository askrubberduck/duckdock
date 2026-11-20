/** @jsxImportSource react */
import { t } from '../i18n/index.ts'
import { Attach, AttChip, type useAttachments } from './attach.tsx'
import { ChipText, type TextBox } from './chip-text.tsx'
import { imeKey } from './keys.ts'
import { PlanBadge, type PlanToggle } from './modals.tsx'
import { QuoteBar, QuoteChip, type useQuotes } from './quote.tsx'
import type { useSlash } from './slash.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// The composer's + menu: plan mode, where the agent has one (⇧Tab in the composer flips it too).
function AddMenu({ plan }: { plan: PlanToggle }) {
  return (
    <MenuButton
      className="x"
      label={t('composer.add')}
      items={() => [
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
      ]}
    >
      <Icon
        name="plus"
        size={14}
      />
    </MenuButton>
  )
}

// A composer, a new chat's or a chat's: its text with the command menu and its attachments as chips in it, then a
// row: attach, chips (what differs per kind), model, Send (stop: a chat's Stop in its place). onKey runs after the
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
      <div className={`box${mode ? ` ${mode}` : ''}${att.over ? ' drop' : ''}`}>
        {slash.popup}
        {quotes.replying && (
          <QuoteBar
            text={quotes.replying}
            remove={quotes.unreply}
          />
        )}
        <ChipText
          input={input}
          value={text}
          onChange={setText}
          tags={[...att.tags, ...quotes.tags]}
          chip={(s) => {
            const a = att.byTag(s),
              q = quotes.byTag(s)
            if (q) return <QuoteChip text={q.text} />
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
          onPaste={att.onPaste}
          onSelect={slash.onSelect}
          onKeyDown={(e) => {
            if (slash.onKey(e) || onKey?.(e)) return
            if (e.key === 'Enter' && !e.shiftKey && !imeKey(e.nativeEvent)) (e.preventDefault(), send())
          }}
        />
        {note}
        <div className="box-row chips">
          <Attach add={att.add} />
          {plan && <AddMenu plan={plan} />}
          {plan && <PlanBadge {...plan} />}
          {chips}
          <span className="grow" />
          {model}
          {stop || (
            <button
              className="primary sm icon-only"
              disabled={(!text.trim() && !att.atts.length && !quotes.replying) || sendOff}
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
