/** @jsxImportSource react */
// The keymap dialog.
import { t } from '../../i18n/index.ts'
import { SLOT_KEY } from '../agents/models.tsx'
import { ALT, kbd, MAC, MOD, SHIFT } from '../keys.ts'
import { Dialog, IconButton } from '../ui/ui.tsx'

// The terminals' page (keys.ts spaceKey).
const T = MAC ? MOD : `${MOD}${SHIFT}`,
  ARROWS = '← → ↑ ↓'
const TERMS = [
  [MAC ? `${T}D ${T}⇧D` : `${T}D ${T}E`, 'keys.split'],
  [`${MAC ? '⇧' : ''}${T}${MAC ? '↩' : 'Enter'}`, 'space.zoom'],
  [`${T}T`, 'dock.newTerm'],
  [`${T}W`, 'keys.endTerm'],
  [`${MAC ? `${ALT}${T}` : T}${ARROWS}`, 'keys.toward'],
  [`${MAC ? `${ALT}${SHIFT}${T}` : `${T}${ALT}`}${ARROWS}`, 'keys.swap'],
] as const

// The keymap: the commands with a key, the keys that are no command, then the terminals' page's own.
export function Keymap({
  cmds,
  close,
}: {
  cmds: { id: string; key?: string; bare?: string; label: string }[]
  close: () => void
}) {
  const groups = [
    ['keys.cmds', cmds.filter((c) => c.key || c.bare).map((c) => [c.id, kbd(c.key) ?? c.bare, c.label] as const)],
    [
      'keys.more',
      (
        [
          [`${MOD}1…9`, 'keys.ws'],
          [`${SLOT_KEY}1…8`, 'keys.slot'],
          [`${ALT}↑ ${ALT}↓`, 'keys.switch'],
          [`${MOD}⇧[ ${MOD}⇧]`, 'keys.switchTab'],
          [`${MOD}[ ${MOD}]`, 'keys.history'],
          [`${MOD}W`, 'keys.closeTab'],
          [`${MOD}${ALT}↓`, 'keys.nextApproval'],
          [`${MOD}${ALT}↑`, 'keys.nextUnread'],
          ['y n a', 'keys.approve'],
          ['esc', 'keys.back'],
          [`${MOD}F`, 'keys.settingsSearch'],
          [`${MOD}S`, 'keys.settingsSave'],
        ] as const
      ).map(([k, m]) => [k, k, t(m)] as const),
    ],
    ['dock.terms', TERMS.map(([k, m]) => [k, k, t(m)] as const)],
  ] as const
  // onboarding.html: the head, then a group's label and a row a key: what it does, its key at the right
  return (
    <Dialog
      className="keymap"
      onClose={close}
    >
      <div className="dialog-head">
        <h2 className="title">{t('keys.title')}</h2>
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div className="km-list">
        {groups.map(([g, rows]) => (
          <section key={g}>
            <div className="section-label">{t(g)}</div>
            {rows.map(([id, k, label]) => (
              <div
                key={id}
                className="line-row dense"
              >
                <span>{label}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
      <p className="xs muted">{t(MAC ? 'keys.noteMac' : 'keys.note')}</p>
    </Dialog>
  )
}
