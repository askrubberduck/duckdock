/** @jsxImportSource react */
// The phone's chat list of a workspace (phone.html screen 2): a sheet from the bottom, opened by the Chat tab. A row:
// the chat's mark and title, its model, permission and last activity; a chat that waits for the human has its badge.
import { Fragment, useState } from 'react'

import { AGENT_NAME } from '../client/look.ts'
import { ago, chatMark, lastActive } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Row } from './app-types.ts'
import { MarkGlyph } from './marks.tsx'
import type { BarActions } from './panes/bar.tsx'
import { Dialog, InBody, Tab } from './ui/ui.tsx'

// The trigger is the head's Chat tab (phone.html "Chat 3 ▾"): shown, a tap opens the sheet; else it goes back (back).
export function PhoneChatSheet({
  wsLabelText,
  chats,
  cur,
  composing,
  pickChat,
  newChat,
  on,
  back,
}: {
  wsLabelText: string
  chats: Row[]
  cur: Row | undefined
  composing: boolean
  pickChat: BarActions['pickChat']
  newChat: BarActions['newChat']
  on: boolean
  back?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tab
        on={on}
        aria-haspopup={on ? 'dialog' : undefined}
        aria-expanded={on ? open : undefined}
        title={on ? t('bar.chatList') : undefined}
        onClick={() => (on ? setOpen(true) : back?.())}
      >
        {t('tab.chat')}
        <span className="meta">
          {chats.length}
          {on && ' ▾'}
        </span>
      </Tab>
      {open && (
        <InBody>
          <Dialog
            className="sheet flush"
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
              {chats.map((c, i) => {
                const on = !composing && c === cur,
                  m = chatMark(c.host.name, c.session),
                  s = c.session
                return (
                  <Fragment key={c.key}>
                    {i > 0 && <div className="mi-sep" />}
                    <button
                      type="button"
                      className={on ? 'mi on' : 'mi'}
                      aria-current={on || undefined}
                      onClick={() => (pickChat(c.host.name, s), setOpen(false))}
                    >
                      <span className="mi-body">
                        <span className="hstack">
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
                  </Fragment>
                )
              })}
            </div>
          </Dialog>
        </InBody>
      )}
    </>
  )
}
