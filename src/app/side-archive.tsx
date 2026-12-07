/** @jsxImportSource react */
// The sidebar's Archived section: every project's archived workspaces and chats, folded by default.
import { AGENT_NAME } from '../client/look.ts'
import { archivedRows, type Group } from '../client/sidebar.ts'
import { ago, key, wsLabel } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { prefs, setPrefs } from './prefs.ts'
import { pressKeys, type SideActions, StatusDot } from './side.tsx'
import { Chev } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'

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
  // Every project's archived workspaces and chats (the chats layout's chats: in its history), in the projects' order,
  // in one section after them.
  const arch = archivedRows(side, chatsOf)
  if (!arch.length) return null
  const open = !!prefs().archOpen,
    press = () => setPrefs({ archOpen: !open })
  return (
    <div className="project archived">
      <div
        className="proj-name"
        onClick={press}
        {...pressKeys(press)}
        aria-expanded={open}
      >
        <Chev />
        <span className="name trunc">{t('side.archived', { n: arch.length })}</span>
      </div>
      {open
        && arch.map(({ h, p, w, at, s }) =>
          s ? (
            <div
              key={key(h.name, s.id)}
              className={`row ws side-chat${key(h.name, s.id) === chatKey ? ' sel' : ''}`}
              onClick={() => pickChat(h.name, s)}
              {...pressKeys(() => pickChat(h.name, s))}
              {...menuOn(() => archivedChatMenu({ h, p, w, at, s }))}
              title={`${s.title}\n${AGENT_NAME[s.agent]} · ${h.name} · ${w.branch ?? wsLabel(w)}`}
            >
              <StatusDot idle />
              <span className="name trunc">{s.title.replace(/\s+/g, ' ').trim() || s.id}</span>
              <span className="ws-end">
                <span className="arch-p">{p.name}</span>
                <span className="ws-acts">
                  <span className="small age">{ago(Date.now() - at)}</span>
                  {h.connected && (
                    <IconButton
                      icon="undo"
                      label={t('side.restore')}
                      onClick={(e) => (e.stopPropagation(), restoreChat(h, s))}
                    />
                  )}
                  {dots(() => archivedChatMenu({ h, p, w, at, s }))}
                </span>
              </span>
            </div>
          ) : (
            <div
              key={key(h.name, w.id)}
              className={`row ws${key(h.name, w.id) === wsKey ? ' sel' : ''}`}
              onClick={() => pickWs(h.name, w.id)}
              {...pressKeys(() => pickWs(h.name, w.id))}
              {...menuOn(() => wsMenu(h, w))}
              title={`${h.name} · ${w.branch} · ${w.dir}`}
            >
              <StatusDot idle />
              <span className="name trunc">
                {wsLabel(w)}
                {w.movedTo && <span className="dim small"> {t('move.movedTo', { host: w.movedTo.host })}</span>}
              </span>
              <span className="ws-end">
                <span className="arch-p">{p.name}</span>
                <span className="ws-acts">
                  <span className="small age">{ago(Date.now() - at)}</span>
                  {h.connected && (
                    <IconButton
                      icon="undo"
                      label={t('side.restore')}
                      onClick={(e) => (e.stopPropagation(), restoreWs(h, w))}
                    />
                  )}
                  {dots(() => wsMenu(h, w))}
                </span>
              </span>
            </div>
          ),
        )}
    </div>
  )
}
