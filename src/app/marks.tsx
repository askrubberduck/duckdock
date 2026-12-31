/** @jsxImportSource react */
// A host's status look and a chat's mark glyph: the sidebar, the host switcher, the bar, the footer and the lists.
import { ASK_GLYPH, hostLook } from '../client/look.ts'
import type { Ask, Mark } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { draftOf, useDraftValue } from './drafts.ts'
import { Icon } from './ui/icons.tsx'

// A host's dot class and status word: the host switcher and the host card.
export const hostSt = (h: HostState) => {
  const l = hostLook(h)
  return { ...l, dot: `${l.role}${l.pulse ? ' pulse' : ''}` }
}
// A chat's mark (store.ts markOf), or the most urgent of a workspace's, project's or host's chats with n of them
// unread; none: idle, a faint ring (a released chat's dashed one). ring false: idle draws an empty slot (the sidebar's
// rows, so their names line up). ask: what an input mark waits for (store.ts askOf); absent: an approval. label: other words for it.
export function MarkGlyph({
  m,
  n = 0,
  released,
  ring = true,
  ask = 'approval',
  label,
}: {
  m?: Mark | 'back' // back: a snoozed chat is back at its term (Needs you alone)
  n?: number
  released?: boolean
  ring?: boolean
  ask?: Ask
  label?: string
}) {
  if (!m && !released && !ring) return <span className="glyph" />

  if (!m)
    return (
      <span
        className="glyph"
        {...(released ? { role: 'img', title: t('status.released'), 'aria-label': t('status.released') } : {})}
      >
        <span className={`dot ${released ? 'released' : 'hollow idle'}`} />
      </span>
    )
  const tip = label ?? (m === 'unread' && n > 1 ? tn('mark.unreadN', n) : t(`mark.${m}`))
  return (
    <span
      className="glyph"
      role="img"
      title={tip}
      aria-label={tip}
    >
      {m === 'working' || m === 'bg' ? (
        <span className={`dot running${m === 'bg' ? ' bg hollow' : ''}`} />
      ) : m === 'input' ? (
        <b className="ask-mark">{ASK_GLYPH[ask]}</b>
      ) : m === 'error' ? (
        <span className="err">
          <Icon
            name="x"
            size={12}
          />
        </span>
      ) : m === 'back' ? (
        <span className="accent">
          <Icon
            name="clock"
            size={12}
          />
        </span>
      ) : (
        <span className="dot fg" />
      )}
    </span>
  )
}

// Quiet pencil marker when a chat or workspace holds an unsent draft.
export function DraftMark({ k }: { k: string }) {
  const has = useDraftValue(() => !!draftOf(k).trim())
  if (!has) return null
  return (
    <span
      className="muted flex-none"
      role="img"
      title={t('draft.unsent')}
      aria-label={t('draft.unsent')}
    >
      <Icon
        name="pencil"
        size={10}
      />
    </span>
  )
}
