/** @jsxImportSource react */
// The keymap dialog.
import { t } from '../i18n/index.ts'
import { ALT, kbd, MAC, MOD } from './keys.ts'
import { SLOT_KEY } from './models.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

// The keymap: the commands with a key, then the keys that are no command.
export function Keymap({
  cmds,
  close,
}: {
  cmds: { id: string; key?: string; bare?: string; label: string }[]
  close: () => void
}) {
  const rows = [
    ...cmds.filter((c) => c.key || c.bare).map((c) => [c.id, kbd(c.key) ?? c.bare, c.label] as const),
    ...(
      [
        [`${MOD}1…9`, 'keys.ws'],
        [`${SLOT_KEY}1…8`, 'keys.slot'],
        [`${ALT}↑ ${ALT}↓`, 'keys.switch'],
        [`${MOD}${ALT}↓`, 'keys.nextApproval'],
        ['y n a', 'keys.approve'],
        ['esc', 'keys.back'],
        [`${MOD}F`, 'keys.settingsSearch'],
        [`${MOD}S`, 'keys.settingsSave'],
      ] as const
    ).map(([k, m]) => [k, k, t(m)] as const),
  ]
  // onboarding.html: the head, then a row a key: what it does, its key at the right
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
        {rows.map(([id, k, label]) => (
          <div
            key={id}
            className="km-row"
          >
            <span>{label}</span>
            <kbd>{k}</kbd>
          </div>
        ))}
      </div>
      <p className="xs muted">{t(MAC ? 'keys.noteMac' : 'keys.note')}</p>
    </Dialog>
  )
}
