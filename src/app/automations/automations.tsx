/** @jsxImportSource react */
// The Automations page: the list by what needs the human, and one automation with its facts and journal. The list and
// the journals come from client/automations/reads.ts; the form is automations/form.tsx.
import { type ReactNode, useEffect, useState } from 'react'

import {
  autoGroups,
  autoLine,
  autoNeeds,
  type AutoState,
  reposOf,
  rowEnd,
} from '../../client/automations/automations.ts'
import { type AutoForm, blankForm, formOf, templateForm, TEMPLATES } from '../../client/automations/form.ts'
import type { Automations } from '../../client/automations/reads.ts'
import { useSlowTick } from '../../client/clock.ts'
import { kitSource } from '../../client/kits/look.ts'
import { AUTO_LOOK } from '../../client/look.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Automation, AutomationId, ForgeCli, Session } from '../../protocol.ts'
import { type Slot } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import type { Confirm } from '../files/changes.tsx'
import { UsageBar } from '../report.tsx'
import { loadout } from '../shared-prefs.ts'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { Empty, Loading } from '../ui/ui.tsx'
import { AutomationForm } from './form.tsx'
import { AutomationSheet } from './sheet.tsx'

const TPL_ICON = {
  prs: 'pullRequest',
  checks: 'listChecks',
  issues: 'circle',
  deps: 'refresh',
  digest: 'layers',
  night: 'terminal',
} as const
const AutoDot = ({ k }: { k: AutoState }) => (
  <span
    className={`dot ${AUTO_LOOK[k].role}${k === 'running' || k === 'starting' ? ' running' : ''}`}
    role="img"
    aria-label={t(`auto.state.${k}`)}
    title={t(`auto.state.${k}`)}
  />
)
const FIND_FROM = 9 // the rows that a search is worth its place for

type Editing = { form: AutoForm; was?: Automation }
let left: Editing | null = null // a form that a login's terminal took the page from
export function AutomationsPage({
  client,
  autos,
  id,
  setId,
  close,
  nav,
  openChat,
  openLabs,
  confirm,
  login,
}: {
  client: WsClient
  autos: Automations
  id?: AutomationId
  setId: (id?: AutomationId) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  openLabs: () => void
  confirm: Confirm
  login: (host: string, cli: ForgeCli) => void
}) {
  useSlowTick()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState(left)
  useEffect(() => void (left = null), [])
  const { rows, live } = autos
  const groups = autoGroups(rows ?? [], q),
    row = rows?.find((r) => r.a.id === id) ?? (id ? undefined : groups[0]?.rows[0])
  const slot = (): Slot => loadout()[0] ?? { agent: 'claude', model: '' }
  const repos = reposOf(state.hosts),
    host = autos.machines[0]?.id
  // a paired device makes and changes none (serve refuses it)
  const make = isRemote
    ? []
    : [
        { id: 'blank', icon: 'plus', label: t('auto.blank'), form: () => blankForm(slot(), host) } as const,
        ...TEMPLATES.map((x) => ({
          id: x.id,
          icon: TPL_ICON[x.id],
          label: t(`auto.tpl.${x.id}`),
          form: () => templateForm(x, slot(), host),
        })),
      ]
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
          <MenuButton
            className="btn solid sm"
            disabled={!live}
            first
            items={() =>
              make.map((x) => ({
                label: x.label,
                glyph: <Icon name={x.icon} />,
                act: () => setEdit({ form: x.form() }),
              }))
            }
          >
            <Icon name="plus" />
            {t('auto.new')}
          </MenuButton>
        )}
      </UsageBar>
      {rows && !live && <div className="banner warn au-away">{t('auto.away', { host: kitSource() ?? '…' })}</div>}
      {!rows ? (
        autos.err ? (
          <Empty>{autos.err}</Empty>
        ) : (
          <Loading />
        )
      ) : !rows.length ? (
        <article className="au-sheet">
          <h2>{t('auto.first')}</h2>
          {make.length > 0 && (
            <>
              <p className="muted">{t('auto.firstNote')}</p>
              <div className="au-start">
                {make.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className="btn"
                    disabled={!live}
                    onClick={() => setEdit({ form: x.form() })}
                  >
                    <Icon name={x.icon} />
                    {x.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </article>
      ) : (
        <div className="au-body">
          <div className="au-list">
            {(rows.length >= FIND_FROM || q) && (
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
                      <small className="muted trunc">{autoLine(r.a, repos)}</small>
                    </span>
                    <span className={`xs ${autoNeeds(r) ? AUTO_LOOK[r.state].role : 'muted'}`}>{rowEnd(r)}</span>
                  </button>
                ))}
              </div>
            ))}
            {!groups.length && <Empty>{t('auto.none')}</Empty>}
          </div>
          <div className="au-pane">
            {row && (
              <AutomationSheet
                key={row.a.id}
                client={client}
                autos={autos}
                row={row}
                repos={repos}
                back={() => setId()}
                edit={() => setEdit({ form: formOf(row.a, slot()), was: row.a })}
                openChat={openChat}
                openLabs={openLabs}
                confirm={confirm}
              />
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
          was={edit.was}
          close={() => setEdit(null)}
          saved={setId}
          login={(host, cli, form) => ((left = { ...edit, form }), login(host, cli))}
        />
      )}
    </section>
  )
}
