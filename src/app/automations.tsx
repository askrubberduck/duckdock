/** @jsxImportSource react */
// The Automations page: the list by what needs the human, and one automation with its facts and journal. The list and
// the journals come from client/automation-reads.ts; the form is automation-form.tsx.
import { type ReactNode, useState } from 'react'

import { type AutoForm, blankForm, formOf, templateForm, TEMPLATES } from '../client/automation-form.ts'
import type { Automations } from '../client/automation-reads.ts'
import { inText, scheduleText } from '../client/automation-when.ts'
import { autoGroups, autoNeeds, type AutoRow, type AutoState, hostsText, reposOf } from '../client/automations.ts'
import { useSlowTick } from '../client/clock.ts'
import { kitSource } from '../client/kit-look.ts'
import { AUTO_LOOK } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Automation, AutomationId, Session } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { AutomationForm } from './automation-form.tsx'
import { AutomationSheet } from './automation-sheet.tsx'
import type { Confirm } from './changes.tsx'
import { loadout, type Slot } from './models.tsx'
import { UsageBar } from './report.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Empty, Loading } from './ui/ui.tsx'

const TPL_ICON = { prs: 'listChecks', deps: 'refresh', digest: 'layers', night: 'terminal' } as const
const AutoDot = ({ k }: { k: AutoState }) => (
  <span
    className={`dot ${AUTO_LOOK[k].role}${k === 'running' || k === 'starting' ? ' running' : ''}`}
    role="img"
    aria-label={t(`auto.state.${k}`)}
    title={t(`auto.state.${k}`)}
  />
)
// What a row says at its end: what needs the human, else when it runs next.
const rowEnd = (r: AutoRow) => (!autoNeeds(r) && r.next ? inText(r.next) : t(`auto.state.${r.state}`))

type Editing = { form: AutoForm; tpl?: string; was?: Automation }
export function AutomationsPage({
  client,
  autos,
  id,
  setId,
  close,
  nav,
  openChat,
  confirm,
}: {
  client: WsClient
  autos: Automations
  id?: AutomationId
  setId: (id?: AutomationId) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  confirm: Confirm
}) {
  useSlowTick()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Editing | null>(null)
  const { rows, live } = autos
  const groups = autoGroups(rows ?? [], q),
    row = rows?.find((r) => r.a.id === id) ?? (id ? undefined : groups[0]?.rows[0])
  const slot = (): Slot => loadout()[0] ?? { agent: 'claude', model: '' }
  // a paired device makes and changes none (serve refuses it)
  const tpls = TEMPLATES.filter(
      (x) => !isRemote && t(`auto.tpl.${x.id}`).toLowerCase().includes(q.trim().toLowerCase()),
    ),
    repos = reposOf(state.hosts)
  return (
    <section
      className={`work autos${id ? ' reading' : ''}`}
      aria-label={t('auto.title')}
    >
      <UsageBar
        nav={nav}
        title={t('auto.title')}
        all={false}
        close={close}
      >
        {!isRemote && (
          <button
            type="button"
            className="btn solid sm"
            disabled={!live}
            onClick={() => setEdit({ form: blankForm(slot()) })}
          >
            <Icon name="plus" />
            {t('auto.new')}
          </button>
        )}
      </UsageBar>
      {rows && !live && <div className="banner warn au-away">{t('auto.away', { host: kitSource() ?? '…' })}</div>}
      {!rows ? (
        autos.err ? (
          <Empty>{autos.err}</Empty>
        ) : (
          <Loading />
        )
      ) : (
        <div className="au-body">
          <div className="au-list">
            {rows.length > 0 && (
              <input
                className="input"
                type="search"
                value={q}
                aria-label={t('auto.find')}
                placeholder={t('auto.find')}
                onChange={(e) => setQ(e.target.value)}
              />
            )}
            {groups.map((g) => (
              <div
                key={g.k}
                role="group"
                aria-label={t(`auto.group.${g.k}`)}
              >
                <div className="rail-lbl">{`${t(`auto.group.${g.k}`)} · ${g.rows.length}`}</div>
                {g.rows.map((r) => (
                  <button
                    key={r.a.id}
                    type="button"
                    className={`nav-it au-row${r === row ? ' on' : ''}`}
                    aria-current={r === row}
                    onClick={() => setId(r.a.id)}
                  >
                    <AutoDot k={r.state} />
                    <span className="au-name">
                      <strong>{r.a.name}</strong>
                      <small className="muted trunc">
                        {`${scheduleText(r.a)} · ${hostsText(r.a, autos.machines, autos.groups)}`}
                      </small>
                    </span>
                    <span className={`xs ${autoNeeds(r) ? AUTO_LOOK[r.state].role : 'muted'}`}>{rowEnd(r)}</span>
                  </button>
                ))}
              </div>
            ))}
            {tpls.length > 0 && (
              <div
                role="group"
                aria-label={t('auto.templates')}
              >
                <div className="rail-lbl">{t('auto.templates')}</div>
                {tpls.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className="nav-it"
                    disabled={!live}
                    onClick={() => setEdit({ form: templateForm(x, slot()), tpl: x.id })}
                  >
                    <span className="lead">
                      <Icon name={TPL_ICON[x.id]} />
                      <span className="trunc">{t(`auto.tpl.${x.id}`)}</span>
                    </span>
                    <Icon name="plus" />
                  </button>
                ))}
              </div>
            )}
            {!groups.length && !tpls.length && <Empty>{t('auto.none')}</Empty>}
          </div>
          <div className="au-pane">
            {row ? (
              <AutomationSheet
                key={row.a.id}
                client={client}
                autos={autos}
                row={row}
                repos={repos}
                back={() => setId()}
                edit={() => setEdit({ form: formOf(row.a, slot()), was: row.a })}
                openChat={openChat}
                confirm={confirm}
              />
            ) : (
              !rows.length && (
                <article className="au-sheet">
                  <h2>{t('auto.first')}</h2>
                  <p className="muted">{t('auto.firstNote')}</p>
                </article>
              )
            )}
          </div>
        </div>
      )}
      {edit && (
        <AutomationForm
          client={client}
          autos={autos}
          repos={repos}
          init={edit.form}
          from={edit.tpl}
          was={edit.was}
          slot={slot()}
          close={() => setEdit(null)}
          saved={setId}
        />
      )}
    </section>
  )
}
