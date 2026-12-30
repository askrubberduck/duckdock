/** @jsxImportSource react */
// The sidebar's Archived section: every project's archived workspaces and chats, folded by default.
import { ago } from '../../client/format.ts'
import { agentName } from '../../client/look.ts'
import { archivedRows, type Group } from '../../client/sidebar.ts'
import { key, wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { Chev } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'
import { pressKeys } from './row.tsx'
import { type SideActions } from './sidebar.tsx'

export function SideArchive({
  side,
  chatKey,
  wsKey,
  a,
}: {
  side: Group[]
  chatKey?: string | null
  wsKey: string | null
  a: SideActions
}) {
  const { chatsOf, pickChat, pickWs, menuOn, dots, wsMenu, archivedChatMenu, restoreChat, restoreWs } = a
  // Every project's archived workspaces and chats (the chats layout's chats: in its history), latest archived first,
  // in one section after them.
  // Those of duckdock's own folders too: a bot's former conversations.
  const own = [...new Set(side.flatMap((g) => g.on.map((x) => x.h)))].flatMap((h) =>
      h.projects.flatMap((p): Group[] =>
        p.auto ? [{ key: `f:${h.name}:${p.id}`, name: p.name, on: [{ h, p }] }] : [],
      ),
    ),
    arch = archivedRows([...side, ...own], (g) => !own.includes(g) && chatsOf(g))
  if (!arch.length) return null
  const open = !!prefs().archOpen,
    press = () => setPrefs({ archOpen: !open })
  return (
    <div className="project archived">
      <div
        className="nav-it strong muted"
        onClick={press}
        {...pressKeys(press)}
        aria-expanded={open}
      >
        <span className="lead">
          <Chev />
          <span className="trunc">{t('side.archived', { n: arch.length })}</span>
        </span>
      </div>
      {open
        && arch.map(({ h, p, w, at, s }) => {
          const k = key(h.name, (s ?? w).id),
            to = (s ?? w).movedTo,
            pick = () => (s ? pickChat(h.name, s) : pickWs(h.name, w.id)),
            menu = () => (s ? archivedChatMenu({ h, p, w, at, s }) : wsMenu(h, w))
          return (
            <div
              key={k}
              className={`nav-it indent ws${k === (s ? chatKey : wsKey) ? ' on' : ''}`}
              onClick={pick}
              {...pressKeys(pick)}
              {...menuOn(menu)}
              title={
                s
                  ? `${s.title}\n${agentName(s.agent)} · ${h.name} · ${w.branch ?? wsLabel(w)}`
                  : `${h.name} · ${w.branch} · ${w.dir}`
              }
            >
              <span className="trunc muted grow">
                {s ? s.title.replace(/\s+/g, ' ').trim() || s.id : wsLabel(w)}
                {to && <span className="muted"> {t('move.movedTo', { host: to.host })}</span>}
              </span>
              <span className="ws-end">
                <span className="meta">{p.name}</span>
                <span className="ws-acts">
                  <span className="meta">{ago(Date.now() - at)}</span>
                  {h.connected && (
                    <IconButton
                      icon="undo"
                      label={t('side.restore')}
                      onClick={(e) => (e.stopPropagation(), s ? restoreChat(h, s) : restoreWs(h, w))}
                    />
                  )}
                  {dots(menu)}
                </span>
              </span>
            </div>
          )
        })}
    </div>
  )
}
