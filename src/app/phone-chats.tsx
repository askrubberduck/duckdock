/** @jsxImportSource react */
// The phone's chat list of a workspace (phone.html screen 2): a sheet from the bottom, opened by the bar's count. A row:
// the chat's mark and title, its model, permission and last activity; a chat that waits for the human has its badge.
import { useState } from 'react'

import { AGENT_NAME } from '../client/look.ts'
import { ago, chatMark, lastActive } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Row } from './app-types.ts'
import type { BarActions } from './panes/bar.tsx'
import { MarkGlyph } from './side.tsx'
import { Icon } from './ui/icons.tsx'
import { Dialog, InBody } from './ui/ui.tsx'

export function PhoneChatSheet({
  wsLabelText,
  chats,
  cur,
  composing,
  pickChat,
  newChat,
}: {
  wsLabelText: string
  chats: Row[]
  cur: Row | undefined
  composing: boolean
  pickChat: BarActions['pickChat']
  newChat: BarActions['newChat']
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="ghost phone-chats-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('bar.chatList')}
        onClick={() => setOpen(true)}
      >
        <span className="meta">{chats.length}</span>
        <Icon
          name="chevronDown"
          size={12}
        />
      </button>
      {open && (
        <InBody>
          <Dialog
            className="sheet"
            aria-label={wsLabelText}
            onClose={() => setOpen(false)}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setOpen(false))}
          >
            <div className="sheet-head">
              <b className="trunc">{t('bar.chats', { ws: wsLabelText })}</b>
              <button
                type="button"
                className="btn solid sm"
                onClick={() => (newChat(), setOpen(false))}
              >
                + {t('cmd.newChat')}
              </button>
            </div>
            <div className="sheet-list">
              {chats.map((c) => {
                const on = !composing && c === cur,
                  m = chatMark(c.host.name, c.session),
                  s = c.session
                return (
                  <button
                    key={c.key}
                    type="button"
                    className={`mi sheet-chat${on ? ' on' : ''}`}
                    aria-current={on || undefined}
                    onClick={() => (pickChat(c.host.name, s), setOpen(false))}
                  >
                    <span className="sheet-chat-l">
                      <span className="sheet-chat-t">
                        <MarkGlyph m={m} />
                        <span className="trunc">{s.title.replace(/\s+/g, ' ').trim() || s.id}</span>
                      </span>
                      <span className="meta trunc">
                        {[
                          s.model ?? AGENT_NAME[s.agent],
                          s.permission,
                          ago(Date.now() - lastActive(c.host.name, s)),
                        ].join(' · ')}
                      </span>
                    </span>
                    {m === 'input' && <span className="badge-need">1</span>}
                  </button>
                )
              })}
            </div>
          </Dialog>
        </InBody>
      )}
    </>
  )
}
