/** @jsxImportSource react */
// The Helpers page: the list, one helper with its instruction, memory and work, and its form; and a helper's part of a
// chat: the pick in a new one, its name and its memory in an open one. A paired device only reads (serve refuses it).
import { type ReactNode, useEffect, useState } from 'react'

import type { AutoRow } from '../client/automations.ts'
import {
  ADVICE_KINDS,
  advises,
  asks,
  autosOf,
  blankHelper,
  chatEnd,
  chatsOf,
  dropHelper,
  HELPER_TEMPLATES,
  helperAt,
  helperEnd,
  mailNames,
  type HelperForm,
  helperForm,
  helperFrom,
  helperLine,
  helperOwner,
  type HelperRow,
  type Helpers,
  type Offer,
  offerForm,
  offerLine,
  offerTask,
  renewed,
  takeNew,
  helperTask,
  kindName,
  nameTaken,
  projectsOf,
  putHelper,
  removeText,
  spent,
  spentText,
  useHelpers,
  worksIn,
} from '../client/helpers.ts'
import { type Notes, notesView, useNotes } from '../client/notes.ts'
import { run } from '../client/notices.ts'
import { labOn, loadModels } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import {
  AGENTS,
  type AutomationId,
  type Helper,
  type HelperId,
  HELPER_CHARS,
  type Project,
  type ProjectId,
  type Session,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Messengers } from './bots.tsx'
import type { Confirm } from './changes.tsx'
import { Diff } from './kit-approve.tsx'
import { loadout, ModelMenu } from './models.tsx'
import { NotesPanel } from './notes.tsx'
import { undoable } from './notices.ts'
import { hasReviewer, PermChip, useHostSettingsValue } from './perm-plan.tsx'
import { UsageBar } from './report.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon } from './ui/icons.tsx'
import { MenuButton, Seg, Select, Toggles } from './ui/menu.tsx'
import { Dialog, DialogX, Empty, Loading } from './ui/ui.tsx'

type Editing = { form: HelperForm; was?: Helper }
export function HelpersPage({
  client,
  autos,
  id,
  setId,
  close,
  nav,
  openChat,
  openAuto,
  startChat,
  confirm,
}: {
  client: WsClient
  autos: readonly AutoRow[] | null
  id?: HelperId
  setId: (id?: HelperId) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  openAuto: (id: AutomationId) => void
  startChat: (host: string, p: Project, x: Helper) => void
  confirm: Confirm
}) {
  const [edit, setEdit] = useState<Editing | null>(null)
  const helpers = useHelpers(client.call, true, client.on),
    { rows, offers, hosts, loading, off } = helpers
  const [at, setAt] = useState<string>(), // the kit's helper that is shown
    picked = offers.find((o) => offerKey(o) === at),
    row = picked ? undefined : (rows.find((r) => r.x.id === id) ?? (id ? undefined : rows[0])),
    offer = picked ?? (row || id ? undefined : offers[0])
  const show = (x?: HelperId) => (setAt(undefined), setId(x))
  const slot = () => loadout()[0] ?? { agent: 'claude' as const, model: '' }
  const make = isRemote
    ? []
    : [
        { id: 'blank', label: t('auto.blank'), form: () => blankHelper(hosts[0]!, slot()) },
        ...HELPER_TEMPLATES.map((k) => ({
          id: k,
          label: t(`helper.tpl.${k}`),
          form: () => blankHelper(hosts[0]!, slot(), k),
        })),
      ]
  const away = off.map((host) => (
    <p
      key={host}
      className="xs muted au-away"
    >
      {t('helper.away', { host })}
    </p>
  ))
  return (
    <section
      className={`work autos${id || picked ? ' reading' : ''}`}
      aria-label={t('helper.title')}
    >
      <UsageBar
        nav={nav}
        title={t('helper.title')}
        all={false}
        close={close}
      >
        {!isRemote && rows.length + offers.length > 0 && (
          <MenuButton
            className="btn solid sm"
            disabled={!hosts.length}
            first
            items={() => make.map((x) => ({ label: x.label, act: () => setEdit({ form: x.form() }) }))}
          >
            <Icon name="plus" />
            {t('helper.new')}
          </MenuButton>
        )}
      </UsageBar>
      {!(rows.length + offers.length) ? (
        loading ? (
          <Loading />
        ) : (
          <article className="au-sheet">
            <div>
              <h2>{t(isRemote ? 'helper.none' : 'helper.first')}</h2>
              {!isRemote && <p className="muted">{t('helper.firstNote')}</p>}
            </div>
            {make.length > 0 && (
              <div className="au-start">
                {make.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className="btn"
                    disabled={!hosts.length}
                    onClick={() => setEdit({ form: x.form() })}
                  >
                    {x.id === 'blank' && <Icon name="plus" />}
                    {x.label}
                  </button>
                ))}
              </div>
            )}
            {away}
          </article>
        )
      ) : (
        <div className="au-body">
          <div className="au-list">
            <div
              role="group"
              aria-label={t('helper.yours')}
              hidden={!rows.length}
            >
              <div className="rail-lbl">{`${t('helper.yours')} · ${rows.length}`}</div>
              {rows.map((r) => (
                <button
                  key={`${r.host}/${r.x.id}`}
                  type="button"
                  className={`nav-it au-row${r === row ? ' on' : ''}`}
                  aria-current={r === row}
                  onClick={() => show(r.x.id)}
                >
                  <span className="au-name">
                    <strong>{r.x.name}</strong>
                    <small className="muted trunc">{helperTask(r.x)}</small>
                  </span>
                  <span className={`xs ${spent(r) ? 'warn' : 'muted'}`}>
                    {(!spent(r) && mailNames(r)) || helperEnd(r)}
                  </span>
                </button>
              ))}
            </div>
            {offers.length > 0 && (
              <div
                role="group"
                aria-label={t('helper.kits')}
              >
                <div className="rail-lbl">{`${t('helper.kits')} · ${offers.length}`}</div>
                {offers.map((o) => (
                  <button
                    key={offerKey(o)}
                    type="button"
                    className={`nav-it au-row${o === offer ? ' on' : ''}`}
                    aria-current={o === offer}
                    onClick={() => setAt(offerKey(o))}
                  >
                    <span className="au-name">
                      <strong>{o.k.name}</strong>
                      <small className="muted trunc">{offerTask(o)}</small>
                    </span>
                    <span className="xs muted">{t('helper.off')}</span>
                  </button>
                ))}
              </div>
            )}
            {away}
          </div>
          <div className="au-pane">
            {row && (
              <HelperSheet
                key={`${row.host}/${row.x.id}`}
                client={client}
                row={row}
                rows={rows}
                autos={autos}
                back={() => show()}
                edit={() => setEdit({ form: helperForm(row), was: row.x })}
                openChat={openChat}
                openAuto={openAuto}
                startChat={startChat}
                confirm={confirm}
              />
            )}
            {offer && (
              <OfferSheet
                o={offer}
                back={() => show()}
                enable={() => setEdit({ form: offerForm(offer, slot()) })}
              />
            )}
          </div>
        </div>
      )}
      {edit && (
        <HelperDialog
          client={client}
          helpers={helpers}
          init={edit.form}
          was={edit.was}
          close={() => setEdit(null)}
          saved={show}
        />
      )}
    </section>
  )
}

const offerKey = ({ host, k }: Offer) => `${host}/${k.kit}/${k.file}`
// A kit's helper before the human enables it: its instruction, and nothing else.
function OfferSheet({ o, back, enable }: { o: Offer; back: () => void; enable: () => void }) {
  return (
    <article className="au-sheet">
      <button
        type="button"
        className="btn ghost back au-back"
        onClick={back}
      >
        <Icon name="arrowLeft" />
        {t('auto.back')}
      </button>
      <header className="au-head">
        <h2>{o.k.name}</h2>
        <span className="au-word muted">{t('helper.off')}</span>
        <span className="grow" />
        {!isRemote && (
          <button
            type="button"
            className="btn solid"
            onClick={enable}
          >
            {t('helper.enable')}
          </button>
        )}
      </header>
      <p className="muted au-line">{offerLine(o)}</p>
      <section>
        <h3>{t('helper.what')}</h3>
        <div className="au-task-text">{o.k.prompt}</div>
      </section>
    </article>
  )
}
// The kit's new instruction beside the one that the helper works by.
// take: none on a paired device, or while the host is down.
function NewText({ was, now, close, take }: { was: string; now: string; close: () => void; take?: () => void }) {
  return (
    <Dialog
      className="wide"
      aria-label={t('helper.newText')}
      onClose={close}
    >
      <div className="dialog-head">
        <b className="grow">{t('helper.newText')}</b>
        <DialogX />
      </div>
      <Diff
        head={t('helper.what')}
        a={was.split('\n')}
        b={now.split('\n')}
      />
      <div className="dialog-foot">
        <button
          type="button"
          className="btn"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        {take && (
          <button
            type="button"
            className="btn solid"
            onClick={() => (close(), take())}
          >
            {t('helper.take')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

function HelperSheet({
  client,
  row,
  rows,
  autos,
  back,
  edit,
  openChat,
  openAuto,
  startChat,
  confirm,
}: {
  client: WsClient
  row: HelperRow
  rows: readonly HelperRow[]
  autos: readonly AutoRow[] | null
  back: () => void
  edit: () => void
  openChat: (host: string, s: Session) => void
  openAuto: (id: AutomationId) => void
  startChat: (host: string, p: Project, x: Helper) => void
  confirm: Confirm
}) {
  const { host, x } = row,
    up = state.hosts.some((h) => h.name === host && h.connected),
    chats = chatsOf(row),
    own = autosOf(autos, x.id),
    projects = projectsOf(row),
    nowhere = x.projects?.length === 0,
    next = renewed(row),
    [compare, setCompare] = useState(false)
  const take = () =>
    next
    && void run(
      putHelper(client.call, host, takeNew(x, next)).then(() =>
        undoable(t('helper.taken', { name: x.name }), () => void run(putHelper(client.call, host, x))),
      ),
    )
  const notes = useNotes(client.call, host, helperOwner(x.id), String(chats[0]?.lastSeq))
  useEffect(() => void (up && loadModels(client.call, host, x.agent)), [up, host, x.agent])
  const remove = () =>
    dropHelper(client.call, host, x.id).then(() => {
      back()
      undoable(t('helper.removed', { name: x.name }), () => void run(putHelper(client.call, host, x)))
    })
  const canStart = up && !spent(row) && projects.length > 0
  const start = (
    <>
      <Icon name="messageSquare" />
      {t('helper.start')}
    </>
  )
  const notice = (text: string, label: string) => (
    <div className="au-notice warn">
      <p className="grow">{text}</p>
      {!isRemote && (
        <button
          type="button"
          className="btn"
          disabled={!up}
          onClick={edit}
        >
          {label}
        </button>
      )}
    </div>
  )
  return (
    <article className="au-sheet">
      <button
        type="button"
        className="btn ghost back au-back"
        onClick={back}
      >
        <Icon name="arrowLeft" />
        {t('auto.back')}
      </button>
      <header className="au-head">
        <h2>{x.name}</h2>
        <span className="grow" />
        {projects.length > 1 ? (
          <MenuButton
            className="btn solid"
            disabled={!canStart}
            first
            items={() => projects.map((p) => ({ label: p.name, act: () => startChat(host, p, x) }))}
          >
            {start}
          </MenuButton>
        ) : (
          <button
            type="button"
            className="btn solid"
            disabled={!canStart}
            onClick={() => startChat(host, projects[0]!, x)}
          >
            {start}
          </button>
        )}
        {!isRemote && (
          <MenuButton
            className="icon-btn"
            label={t('menu.more')}
            disabled={!up}
            items={() => [
              { label: t('auto.edit'), act: edit },
              {
                label: t('common.remove'),
                danger: true,
                act: () => confirm(removeText(row, autos), t('common.remove'), remove),
              },
            ]}
          >
            <Icon name="more" />
          </MenuButton>
        )}
      </header>
      <p className="muted au-line">{helperLine(row)}</p>
      {nowhere
        ? notice(t('helper.nowhere'), t('helper.pick'))
        : spent(row) && notice(spentText(row), t('helper.raise'))}
      {next && (
        <div className="au-notice warn">
          <p className="grow">
            <b>{t('helper.kitChanged')}</b> {t('helper.kitFormer')}
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => setCompare(true)}
          >
            {t('helper.compare')}
          </button>
          {!isRemote && (
            <button
              type="button"
              className="btn solid"
              disabled={!up}
              onClick={take}
            >
              {t('helper.take')}
            </button>
          )}
        </div>
      )}
      {next && compare && (
        <NewText
          was={x.prompt}
          now={next.prompt}
          close={() => setCompare(false)}
          take={isRemote || !up ? undefined : take}
        />
      )}
      <section>
        <h3>{t('helper.what')}</h3>
        <div className="au-task-text">{x.prompt}</div>
      </section>
      {asks(x).length > 0 && (
        <section>
          <h3>{t('helper.f.asks')}</h3>
          <p>{asks(x).join(', ')}</p>
          <p className="xs muted">{t('helper.asksNote')}</p>
        </section>
      )}
      <section className="vstack gap-2">
        <NotesPanel
          notes={notes}
          host={host}
          none={t('helper.noteNone')}
          openChat={openChat}
          head={<h3>{t('notes.title')}</h3>}
        />
      </section>
      <section>
        <h3>{t('helper.works')}</h3>
        {chats.length + own.length > 0 ? (
          <div className="au-log">
            {chats.map((s) => (
              <button
                key={s.id}
                type="button"
                className="au-event au-link"
                onClick={() => openChat(host, s)}
              >
                <span className="trunc">{s.title || s.id}</span>
                <span className="grow" />
                <span className="xs muted">{chatEnd(row, s)}</span>
              </button>
            ))}
            {own.map(({ a }) => (
              <button
                key={a.id}
                type="button"
                className="au-event au-link"
                onClick={() => openAuto(a.id)}
              >
                <span className="trunc">{a.name}</span>
                <span className="grow" />
                <span className="xs muted">{t('helper.auto')}</span>
              </button>
            ))}
          </div>
        ) : (
          <Empty>{t('helper.worksNone')}</Empty>
        )}
      </section>
      <Messengers
        client={client}
        row={row}
        all={rows.filter((r) => r.host === host)}
        up={up}
      />
    </article>
  )
}

const Part = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="frow au-part">
    <b>{label}</b>
    <div className="au-stack">{children}</div>
  </div>
)
function HelperDialog({
  client,
  helpers,
  init,
  was,
  close,
  saved,
}: {
  client: WsClient
  helpers: Helpers
  init: HelperForm
  was?: Helper
  close: () => void
  saved: (id: HelperId) => void
}) {
  const [f, setF] = useState(init),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState('')
  const put = (x: Partial<HelperForm>) => setF((y) => ({ ...y, ...x }))
  const reviewer = hasReviewer(useHostSettingsValue(client.call, f.host, f.host)),
    projects = (state.hosts.find((h) => h.name === f.host)?.projects ?? []).filter((p) => !p.auto),
    whole = helperFrom(f),
    taken = nameTaken(helpers.rows, f),
    badMax = !!f.max.trim() && !(Number(f.max.trim().replace(',', '.')) > 0)
  const save = () => {
    if (!whole || taken || busy) return
    setBusy(true)
    setErr('')
    putHelper(client.call, f.host, whole).then(
      () => (close(), saved(whole.id)),
      (e: unknown) => (setErr(msg(e)), setBusy(false)),
    )
  }
  const flip = (id: ProjectId) =>
    f.projects && put({ projects: f.projects.includes(id) ? f.projects.filter((p) => p !== id) : [...f.projects, id] })
  const title = t(was ? 'helper.edit' : 'helper.new')
  return (
    <Dialog
      className="au-form"
      aria-label={title}
      aria-busy={busy}
      dirty={f !== init}
      onClose={close}
      onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), save())}
    >
      <div className="dialog-head">
        <b className="grow">{title}</b>
        <DialogX />
      </div>
      <Part label={t('helper.f.name')}>
        <input
          className="input"
          autoFocus
          aria-label={t('helper.f.name')}
          aria-invalid={taken}
          maxLength={100}
          value={f.name}
          onChange={(e) => put({ name: e.target.value })}
        />
        {taken && (
          <p
            className="xs err"
            role="alert"
          >
            {t('helper.f.taken', { name: f.name.trim() })}
          </p>
        )}
      </Part>
      <Part label={t('helper.what')}>
        <div className="dock-comp au-task">
          <div className="dock-main">
            <textarea
              className="textarea"
              rows={4}
              maxLength={HELPER_CHARS}
              aria-label={t('helper.what')}
              placeholder={t('helper.f.hint')}
              value={f.prompt}
              onChange={(e) => put({ prompt: e.target.value })}
            />
          </div>
          <div className="au-chips">
            <ModelMenu
              call={client.call}
              host={f.host}
              agents={AGENTS}
              value={f.slot}
              set={(slot) => put({ slot })}
            />
            <PermChip
              value={f.permission}
              set={(v) => v && put({ permission: v })}
              reviewer={reviewer}
            />
          </div>
        </div>
      </Part>
      <Part label={t('helper.f.where')}>
        <div className="au-ctl">
          {!was && helpers.hosts.length > 1 && (
            <Select
              label={t('helper.f.host')}
              value={f.host}
              options={helpers.hosts.map((h) => ({ value: h, label: h }))}
              onChange={(host) => put({ host, projects: f.projects && [] })}
            />
          )}
          <Seg
            label={t('helper.f.where')}
            value={f.projects ? 'some' : 'all'}
            options={(['all', 'some'] as const).map((k) => ({ value: k, label: t(`helper.f.${k}`) }))}
            onChange={(k) => put({ projects: k === 'all' ? null : (f.projects ?? []) })}
          />
        </div>
        {f.projects
          && (projects.length ? (
            <Toggles
              label={t('helper.f.some')}
              on={f.projects}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              onChange={flip}
            />
          ) : (
            <p className="muted">{t('helper.f.noProjects')}</p>
          ))}
      </Part>
      {labOn('factory') && (
        <Part label={t('helper.f.asks')}>
          {advises(f.slot.agent) && (
            <Toggles
              label={t('helper.f.asks')}
              on={f.kinds}
              options={ADVICE_KINDS.map((k) => ({ value: k, label: kindName(k) }))}
              onChange={(k) => put({ kinds: f.kinds.includes(k) ? f.kinds.filter((x) => x !== k) : [...f.kinds, k] })}
            />
          )}
          <p className="xs muted">{t(advises(f.slot.agent) ? 'helper.f.asksNote' : 'helper.f.asksClaude')}</p>
        </Part>
      )}
      <Part label={t('helper.f.max')}>
        <input
          className="input au-min"
          inputMode="decimal"
          aria-label={t('helper.f.max')}
          aria-invalid={badMax}
          value={f.max}
          onChange={(e) => put({ max: e.target.value })}
        />
        <p className={`xs ${badMax ? 'err' : 'muted'}`}>
          {t(
            badMax
              ? 'helper.f.maxBad'
              : labOn('factory') && advises(f.slot.agent) && f.kinds.length
                ? 'helper.f.maxNoteAsk'
                : 'helper.f.maxNote',
          )}
        </p>
      </Part>
      <div className="dialog-foot au-foot">
        <span
          className={`xs grow ${err ? 'err' : 'muted'}`}
          aria-live="polite"
        >
          {err || (!was && t('helper.f.memory'))}
        </span>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={!whole || taken || busy}
          onClick={save}
        >
          {t(was ? 'common.save' : 'helper.f.create')}
        </button>
      </div>
    </Dialog>
  )
}

// A new chat's pick of who works in it; none while no helper of the host works in the project.
export function HelperPick({
  call,
  host,
  project,
  value,
  set,
}: {
  call: WsClient['call']
  host: string
  project: ProjectId
  value: HelperId | undefined
  set: (x?: Helper) => void
}) {
  const { rows: all, hosts } = useHelpers(call),
    on = labOn('bots'),
    rows = on ? all.filter((r) => r.host === host && worksIn(r.x, project)) : [],
    row = helperAt(rows, host, value),
    gone = !!value && !row && (!on || hosts.includes(host))
  // the bots are off, or it is removed, or not in this project any more: hostd would refuse the chat
  useEffect(() => void (gone && set()), [gone])
  if (!rows.length) return null
  return (
    <MenuButton
      className="perm-chip"
      title={t('helper.by')}
      items={() => [
        { label: t('helper.no'), checked: !row, act: () => set() },
        ...rows.map((r) => ({
          label: r.x.name,
          note: spent(r) ? spentText(r) : helperTask(r.x),
          checked: r === row,
          disabled: spent(r),
          act: () => set(r.x),
        })),
      ]}
    >
      {row?.x.name ?? t('helper.no')}
      {' ▾'}
    </MenuButton>
  )
}
// An open chat's helper: it does not change. Off in the Labs, the chat goes on without it.
export function HelperLabel({ call, host, id }: { call: WsClient['call']; host: string; id: HelperId }) {
  const found = helperAt(useHelpers(call).rows, host, id),
    row = labOn('bots') && found
  return (
    row && (
      <span
        className="perm-chip"
        title={t('helper.by')}
      >
        {row.x.name}
      </span>
    )
  )
}
const liveNotes = (notes: Notes) => (notes.v ? notesView(notes.v.notes).live.length : 0)
// What the chat's helper remembers, folded over the chat.
export function HelperMemory({
  call,
  host,
  s,
  openChat,
}: {
  call: WsClient['call']
  host: string
  s: Session
  openChat: (host: string, s: Session) => void
}) {
  const found = helperAt(useHelpers(call).rows, host, s.helper),
    row = labOn('bots') ? found : undefined,
    notes = useNotes(call, row && host, row && helperOwner(row.x.id), s.status),
    n = liveNotes(notes)
  if (!row || !n) return null
  return (
    <details className="helper-mem">
      <summary>
        <Chev />
        {t('helper.remembers', { name: row.x.name, n })}
      </summary>
      <div className="vstack gap-2">
        <NotesPanel
          notes={notes}
          host={host}
          openChat={openChat}
        />
      </div>
    </details>
  )
}
