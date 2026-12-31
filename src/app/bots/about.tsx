/** @jsxImportSource react */
// About a bot, beside its conversation: what it does and when, what it remembers and may do, the messenger, its end;
// and the form that changes it. A paired device only reads (serve refuses the rest).
import { type ReactNode, useEffect, useState } from 'react'

import {
  advises,
  asksLines,
  boundsText,
  badMax,
  canAdvise,
  deedText,
  doesLines,
  doneToday,
  dropHelper,
  helperForm,
  type HelperForm,
  helperFrom,
  helperOwner,
  type HelperRow,
  lookText,
  nameTaken,
  notSo,
  projectsOf,
  putHelper,
  renewed,
  setAdvice,
  permissionOf,
  spentText,
  takeNew,
  useJournal,
  works,
} from '../../client/bots/helpers.ts'
import { flip } from '../../client/kits/look.ts'
import { notesView, useNotes } from '../../client/notes.ts'
import { run } from '../../client/notices.ts'
import { loadModels } from '../../client/scope.ts'
import { key, sessionOf } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  hasJob,
  type Helper,
  HELPER_CHARS,
  type HelperDeed,
  HUMAN_KINDS,
  type Session,
} from '../../protocol.ts'
import { ModelMenu } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import { Part } from '../automations/form.tsx'
import { hasReviewer, PermChip, useHostSettingsValue } from '../chat/perm-plan.tsx'
import type { Confirm } from '../files/changes.tsx'
import { Diff } from '../kits/approve.tsx'
import { NotesPanel } from '../notes.tsx'
import { undoable } from '../notices.ts'
import { useSave } from '../settings/kit.tsx'
import { isRemote } from '../tauri.ts'
import { Seg, Toggles } from '../ui/menu.tsx'
import { Dialog, DialogX, Switch } from '../ui/ui.tsx'
import { BotMail } from './bots.tsx'

export const Sec = ({ title, act, children }: { title: string; act?: ReactNode; children: ReactNode }) => (
  <section>
    <div className="hstack">
      <h3 className="grow">{title}</h3>
      {act}
    </div>
    {children}
  </section>
)
// A line of a bot's facts: here, and on the card of a change (bots/page.tsx).
export const Fact = ({ name, value }: { name: string; value: string }) => (
  <div className="bot-fact">
    <span className="grow">{name}</span>
    <span className="muted">{value}</span>
  </div>
)
export const Choice = ({
  label,
  note,
  on,
  off,
  set,
}: {
  label: string
  note: string
  on: boolean
  off: boolean
  set: () => void
}) => (
  <div className="bot-fact">
    <span className="grow vstack">
      {label}
      <span className="xs muted">{note}</span>
    </span>
    <Switch
      aria-label={label}
      checked={on}
      disabled={off}
      onChange={set}
    />
  </div>
)
const FEW = 3 // notes on the panel, the rest behind "All"

export function BotAbout({
  client,
  row,
  rows,
  openChat,
  confirm,
  left,
}: {
  client: WsClient
  row: HelperRow
  rows: readonly HelperRow[]
  openChat: (host: string, s: Session) => void
  confirm: Confirm
  left: () => void // the bot is gone
}) {
  const { host, x, up, talk } = row,
    { call } = client,
    off = !up || isRemote,
    next = renewed(row),
    wakes = row.state?.wakes ?? [],
    busy = [talk, ...row.tasks].filter((s) => s && works(s)),
    [open, setOpen] = useState<'form' | 'notes' | 'text' | 'did'>(),
    close = () => setOpen(undefined)
  const notes = useNotes(call, host, helperOwner(x.id), String(talk?.lastSeq)),
    all = notes.v ? notesView(notes.v.notes).live : [],
    kept = all.filter((n) => HUMAN_KINDS.includes(n.kind)),
    deeds = useJournal(call, row)
  useEffect(() => void (up && loadModels(call, host, x.agent)), [up, host, x.agent])
  const take = () =>
    next
    && void run(
      putHelper(call, host, takeNew(x, next)).then(() =>
        undoable(t('helper.taken', { name: x.name }), () => void run(putHelper(call, host, x))),
      ),
    )
  const remove = () =>
    dropHelper(call, host, x.id).then(() => {
      left()
      undoable(t('helper.removed', { name: x.name }), () => void run(call(host, 'helper.put', { helper: x, wakes })))
    })
  return (
    <aside
      className="bot-about"
      aria-label={t('helper.about')}
    >
      {hasJob(x) && (
        <Sec
          title={t('helper.doing')}
          act={
            !isRemote && (
              <button
                type="button"
                className="btn ghost sm"
                disabled={off}
                onClick={() => setOpen('form')}
              >
                {t('helper.change')}
              </button>
            )
          }
        >
          <p className="bot-what">{x.prompt}</p>
          <p className="xs muted">{boundsText(host, x)}</p>
          {row.tasks.filter(works).map((s) => (
            <p
              key={s.id}
              className="xs muted"
            >
              {t('helper.nowDoing', { task: s.title.trim() || s.id })}
            </p>
          ))}
          {next && (
            <>
              <p className="xs warn">{`${t('helper.kitChanged')} ${t('helper.kitFormer')}`}</p>
              <button
                type="button"
                className="btn sm"
                onClick={() => setOpen('text')}
              >
                {t('helper.compare')}
              </button>
            </>
          )}
        </Sec>
      )}
      {row.state && hasJob(x) && (
        <>
          <Sec title={t('helper.doesAlone')}>
            {doesLines(host, row.state, 'does').map((y) => (
              <p key={y}>{y}</p>
            ))}
          </Sec>
          <Sec title={t('helper.asksYou')}>
            {asksLines(row.state).map((y) => (
              <p key={y}>{y}</p>
            ))}
          </Sec>
        </>
      )}
      <Sec
        title={t('helper.remembers')}
        act={
          notes.v && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => setOpen('notes')}
            >
              {all.length || isRemote ? t('helper.notesAll', { n: all.length }) : t('notes.add')}
            </button>
          )
        }
      >
        {kept.slice(0, FEW).map((n) => (
          <p key={n.id}>{n.text}</p>
        ))}
        {!kept.length && <p className="xs muted">{t('helper.noteNone')}</p>}
      </Sec>
      <Sec
        title={t('helper.todayTitle')}
        act={
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setOpen('did')}
          >
            {t('helper.journal')}
          </button>
        }
      >
        <Fact
          name={t('helper.deeds')}
          value={String(doneToday(deeds).length)}
        />
        <Fact
          name={t('helper.spentLabel')}
          value={spentText(row)}
        />
      </Sec>
      {row.state && hasJob(x) && (
        <section>
          <Choice
            label={t('helper.alone')}
            note={lookText(row) || t('helper.aloneNote')}
            on={!row.state.off}
            off={off}
            set={() => void run(call(host, 'helper.set', { id: x.id, off: !row.state!.off }))}
          />
          <p className="xs muted">{t('helper.tellIt')}</p>
        </section>
      )}
      <BotMail
        client={client}
        row={row}
      />
      {canAdvise(x) && (
        <Choice
          label={t('helper.advise')}
          note={t('helper.adviseNote')}
          on={advises(x)}
          off={off}
          set={() => void run(putHelper(call, host, setAdvice(x, !advises(x))))}
        />
      )}
      <div className="hstack flex-wrap gap-2">
        <button
          type="button"
          className="btn ghost sm"
          disabled={!up || !busy.length}
          onClick={() => busy.forEach((s) => void run(call(host, 'session.interrupt', { session: s!.id })))}
        >
          {t('helper.stop')}
        </button>
        <button
          type="button"
          className="btn ghost sm"
          disabled={!up || !talk?.lastSeq}
          onClick={() =>
            confirm(t('helper.anewAsk'), t('helper.anewGo'), () => call(host, 'helper.talk', { id: x.id, anew: true }))
          }
        >
          {t('helper.anew')}
        </button>
        {!isRemote && (
          <button
            type="button"
            className="btn ghost sm"
            disabled={off}
            onClick={() =>
              confirm(
                `${t('helper.removeAsk', { name: x.name })} ${t('helper.removeBack')}`,
                t('common.remove'),
                remove,
              )
            }
          >
            {t('common.remove')}
          </button>
        )}
      </div>
      {open === 'form' && (
        <BotForm
          {...{ client, rows, host, x, close }}
          save={(y) => putHelper(call, host, y)}
        />
      )}
      {open === 'text' && next && (
        <NewText
          was={x.prompt}
          now={next.prompt}
          close={close}
          take={off ? undefined : take}
        />
      )}
      {open === 'did' && <Journal {...{ client, row, deeds, openChat, close }} />}
      {open === 'notes' && (
        <Dialog
          className="wide"
          aria-label={t('helper.remembers')}
          onClose={close}
        >
          <div className="dialog-head">
            <b className="grow">{t('helper.remembers')}</b>
            <DialogX />
          </div>
          <NotesPanel
            notes={notes}
            host={host}
            none={t('helper.noteNone')}
            openChat={openChat}
          />
        </Dialog>
      )}
    </aside>
  )
}

// What the bot did by itself, and the human's word against any of it, which goes into the conversation.
function Journal({
  client,
  row: { host, up, talk },
  deeds,
  openChat,
  close,
}: {
  client: WsClient
  row: HelperRow
  deeds: readonly HelperDeed[]
  openChat: (host: string, s: Session) => void
  close: () => void
}) {
  const deny = (d: HelperDeed) => {
    close()
    void run(client.call(host, 'session.send', { session: talk!.id, text: notSo(d), rid: crypto.randomUUID() }))
  }
  return (
    <Dialog
      className="wide"
      aria-label={t('helper.journal')}
      onClose={close}
    >
      <div className="dialog-head">
        <b className="grow">{t('helper.journal')}</b>
        <DialogX />
      </div>
      {!deeds.length && <p className="muted">{t('helper.journalNone')}</p>}
      <ul className="mem-notes">
        {deeds.map((d) => {
          const chat = d.chat && sessionOf(key(host, d.chat))
          return (
            <li
              key={d.id}
              className="mem-note"
            >
              <div className="grow vstack">
                {chat ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => (close(), openChat(host, chat))}
                  >
                    {deedText(d)}
                  </button>
                ) : (
                  <span>{deedText(d)}</span>
                )}
                {d.text && <span className="xs muted">{d.text}</span>}
              </div>
              <span className="xs muted">{fmtTime(d.ts)}</span>
              {talk && (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={!up}
                  onClick={() => deny(d)}
                >
                  {t('helper.notSo')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </Dialog>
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

// What the bot is, or asks to be (x), changed by hand. save: makes it so.
export function BotForm({
  client,
  rows,
  host,
  x,
  close,
  save,
  go: label,
}: {
  client: WsClient
  rows: readonly HelperRow[]
  host: string
  x: Helper
  close: () => void
  save: (x: Helper) => Promise<unknown>
  go?: string // the button's word, when the save does more
}) {
  const [init] = useState(() => helperForm(host, x)),
    [f, setF] = useState(init),
    { busy, err, go } = useSave()
  const put = (x: Partial<HelperForm>) => setF((y) => ({ ...y, ...x }))
  const reviewer = hasReviewer(useHostSettingsValue(client.call, f.host, f.host)),
    projects = projectsOf({ host: f.host, x: {} }),
    whole = helperFrom(f),
    taken = nameTaken(rows, f),
    noSum = badMax(f)
  const submit = () => {
    if (!whole || taken || busy) return
    void go(() => save(whole)).then((ok) => ok && close())
  }
  const title = t('helper.edit')
  return (
    <Dialog
      className="au-form"
      aria-label={title}
      aria-busy={busy}
      dirty={f !== init}
      onClose={close}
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
              value={permissionOf(f.host, f)}
              set={(v) => v && put({ permission: v })}
              reviewer={reviewer}
            />
          </div>
        </div>
      </Part>
      <Part label={t('helper.where')}>
        <div className="au-ctl">
          <Seg
            label={t('helper.where')}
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
              onChange={(id) => put({ projects: flip(f.projects!, id) })}
            />
          ) : (
            <p className="muted">{t('helper.f.noProjects')}</p>
          ))}
      </Part>
      <Part label={t('helper.f.max')}>
        <input
          className="input au-min"
          inputMode="decimal"
          aria-label={t('helper.f.max')}
          aria-invalid={noSum}
          value={f.max}
          onChange={(e) => put({ max: e.target.value })}
        />
        <p className={`xs ${noSum ? 'err' : 'muted'}`}>{t(noSum ? 'helper.f.maxBad' : 'helper.f.maxNote')}</p>
      </Part>
      <div className="dialog-foot au-foot">
        <span
          className="xs grow err"
          aria-live="polite"
        >
          {err}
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
          onClick={submit}
        >
          {label || t('common.save')}
        </button>
      </div>
    </Dialog>
  )
}
