/** @jsxImportSource react */
// The Labs dialog: features in testing.
import { LABS } from '../client/labs.ts'
import { t } from '../i18n/index.ts'
import { hostBrowsing, setLinks } from './models.tsx'
import { Dialog, Switch } from './ui/ui.tsx'

// Each switch saves at once, into the prefs file the TUI shares.
export function Labs({ close }: { close: () => void }) {
  const on = hostBrowsing().labs
  return (
    <Dialog
      className="labs"
      onClose={close}
    >
      <h3>{t('labs.title')}</h3>
      <p className="muted">{t('labs.note')}</p>
      <div className="labs-list">
        {LABS.filter((id) => id !== 'board' && id !== 'artifacts').map((id) => (
          <div
            key={id}
            className="line-row lab-row"
          >
            <div className="grow">
              <b>{t(`labs.${id}`)}</b> <span className="lab-tag">{t('settings.experimental')}</span>
              <small className="muted">{t(`labs.${id}.note`)}</small>
            </div>
            <Switch
              name={`lab-${id}`}
              aria-label={t(`labs.${id}`)}
              checked={on.includes(id)}
              onChange={(e) => setLinks({ labs: e.target.checked ? [...on, id] : on.filter((x) => x !== id) })}
            />
          </div>
        ))}
        {/* a beta with no switch: it is on */}
        <div className="line-row lab-row">
          <div className="grow">
            <b>{t('labs.folders')}</b> <span className="lab-tag beta">{t('settings.beta')}</span>
            <small className="muted">{t('labs.folders.note')}</small>
          </div>
        </div>
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn solid"
          onClick={close}
        >
          {t('labs.done')} <kbd>esc</kbd>
        </button>
      </div>
    </Dialog>
  )
}
