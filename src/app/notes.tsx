/** @jsxImportSource react */
// What an automation or a project's foreman remembers: its notes by kind, what is gone, and the form of one. A paired
// device only reads them (serve refuses the rest).
import { type ReactNode, useState } from 'react'

import {
  draftOf,
  ended,
  foremanOwner,
  goneMeta,
  justKept,
  noRoom,
  NOTE_TERMS,
  noteMeta,
  type Notes,
  type NoteTerm,
  notesView,
  sizeText,
  termOf,
  termText,
  useNotes,
} from '../client/notes.ts'
import { notify, run } from '../client/notices.ts'
import { msg, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { type Note, NOTE_CHARS, NOTE_KINDS, type ProjectId, type Session } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { isRemote } from './tauri.ts'
import { Chev, Icon } from './ui/icons.tsx'
import { MenuButton, Seg, Select } from './ui/menu.tsx'
import { Empty, Loading } from './ui/ui.tsx'

const forget = (notes: Notes, n: Note) =>
  run(
    notes.forget(n.id).then(() => {
      notify(t('notes.gone'), 'info', {
        act: { label: t('notes.restore'), run: () => void run(notes.restore(n.id)) },
      })
    }),
  )

export function NotesPanel({
  notes,
  host,
  head,
  none = t('notes.noneHint'),
  openChat,
}: {
  notes: Notes
  host: string
  head?: ReactNode
  none?: string // what an empty memory says
  openChat: (host: string, s: Session) => void
}) {
  const [edit, setEdit] = useState<Editing>() // here, not in the form: the note under it may go meanwhile
  const { v, err, up } = notes,
    all = v?.notes ?? [],
    { groups, live, gone } = notesView(all),
    was = edit?.was && live.find((x) => x.id === edit.was!.id) // none: a new note, or the one edited is gone
  const chat = (n: Note) =>
    n.session && state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === n.session)
  const begin = (n?: Note) => setEdit({ was: n, kind: n?.kind ?? 'order', text: n?.text ?? '', term: termOf(n) })
  const form = edit && (
    <NoteForm
      all={all}
      edit={edit}
      set={setEdit}
      put={() => notes.put({ ...draftOf(edit.kind, edit.text, edit.term, edit.was), was: was?.id })}
      close={() => setEdit(undefined)}
    />
  )
  const row = (n: Note) =>
    was?.id === n.id ? (
      <li key={n.id}>{form}</li>
    ) : (
      <li
        key={n.id}
        className="mem-note"
      >
        <div className="grow">
          <div>{n.text}</div>
          <div className="xs muted">{noteMeta(n, host)}</div>
        </div>
        {(!isRemote || chat(n)) && (
          <MenuButton
            className="icon-btn"
            label={t('menu.more')}
            items={() => {
              const s = chat(n)
              return [
                ...(isRemote ? [] : [{ label: t('auto.edit'), act: () => begin(n) }]),
                ...(s ? [{ label: t('auto.openChat'), act: () => openChat(host, s) }] : []),
                ...(isRemote ? [] : [{ label: t('common.remove'), danger: true, act: () => void forget(notes, n) }]),
              ]
            }}
          >
            <Icon name="more" />
          </MenuButton>
        )}
      </li>
    )
  return (
    <>
      <div className="hstack gap-2">
        {head}
        <span className="grow" />
        {live.length > 0 && <span className="xs muted">{sizeText(all)}</span>}
        {v && !isRemote && !edit && (
          <button
            type="button"
            className="btn sm"
            onClick={() => begin()}
          >
            <Icon name="plus" />
            {t('notes.add')}
          </button>
        )}
      </div>
      {!up && <p className="warn">{t('notes.away', { host })}</p>}
      {err && <p className="err">{err}</p>}
      {up && !v && !err && <Loading />}
      {!was && form}
      {v && !live.length && !edit && <Empty>{isRemote ? t('notes.none') : none}</Empty>}
      {groups.map(({ kind, xs }) =>
        kind === 'fact' ? (
          <details key={kind}>
            <summary>
              <Chev />
              {`${t('notes.kinds.fact')} · ${xs.length}`}
            </summary>
            <ul className="mem-notes">{xs.map(row)}</ul>
          </details>
        ) : (
          <div key={kind}>
            <h4 className="mem-cap">{t(`notes.kinds.${kind}`)}</h4>
            <ul className="mem-notes">{xs.map(row)}</ul>
          </div>
        ),
      )}
      {gone.length > 0 && (
        <details>
          <summary>
            <Chev />
            {`${t('notes.goneHead')} · ${gone.length}`}
          </summary>
          <ul className="mem-notes">
            {gone.map((n) => (
              <li
                key={n.id}
                className="mem-note"
              >
                <div className="grow">
                  <div className="muted">{n.text}</div>
                  <div className="xs muted">{goneMeta(n, all)}</div>
                </div>
                {!isRemote && !ended(n) && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => run(notes.restore(n.id))}
                  >
                    {t('notes.restore')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {v && <p className="xs muted">{t(isRemote ? 'notes.remote' : 'notes.noRight')}</p>}
    </>
  )
}

type Editing = { was?: Note; kind: Note['kind']; text: string; term: NoteTerm }
function NoteForm({
  all,
  edit: { was, kind, text, term },
  set,
  put,
  close,
}: {
  all: readonly Note[]
  edit: Editing
  set: (f: (x?: Editing) => Editing | undefined) => void
  put: () => Promise<unknown>
  close: () => void
}) {
  const [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  const change = (x: Partial<Editing>) => set((y) => y && { ...y, ...x })
  const full = noRoom(all, text, was?.id),
    terms = [...(termOf(was) === 'keep' ? ['keep' as const] : []), ...NOTE_TERMS]
  const save = () => {
    if (busy || full || !text.trim()) return
    setBusy(true)
    setErr('')
    put().then(close, (e: unknown) => (setErr(msg(e)), setBusy(false)))
  }
  return (
    <form
      className="mem-form"
      onSubmit={(e) => (e.preventDefault(), save())}
      onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), save())}
    >
      <Seg
        label={t('notes.kind')}
        value={kind}
        options={NOTE_KINDS.map((k) => ({ value: k, label: t(`notes.kind.${k}`) }))}
        onChange={(kind) => change({ kind })}
      />
      <textarea
        className="input"
        rows={3}
        autoFocus
        aria-label={t('notes.note')}
        placeholder={t('notes.hint')}
        maxLength={NOTE_CHARS}
        value={text}
        onChange={(e) => change({ text: e.target.value })}
      />
      {(full || err) && (
        <div
          className="err"
          role="alert"
        >
          {full || err}
        </div>
      )}
      <div className="hrow gap-2">
        <Select
          label={t('notes.term')}
          value={term}
          options={terms.map((k) => ({ value: k, label: termText(k, was) }))}
          onChange={(term) => change({ term })}
        />
        <span className="grow" />
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="submit"
          className="btn solid"
          disabled={busy || !!full || !text.trim()}
        >
          {t('common.save')}
        </button>
      </div>
      <p className="xs muted">{t('notes.kindsNote')}</p>
    </form>
  )
}

// What the foreman remembers in a project, folded under its questions. name: the project's, if the feed has several.
export function ForemanMemory({
  client,
  p,
  again,
  changed,
  name,
  openChat,
}: {
  client: WsClient
  p: { host: string; id: ProjectId }
  again: string // useNotes'
  changed: () => void // and its
  name?: string
  openChat: (host: string, s: Session) => void
}) {
  const notes = useNotes(client.call, p.host, foremanOwner(p.id), again, changed),
    n = notes.v && notesView(notes.v.notes).live.length
  if (!notes.v || (name && !n)) return null // of several projects, those with notes
  return (
    <details>
      <summary>
        <Chev />
        {[t('notes.foreman'), name, n].filter((x) => x !== undefined).join(' · ')}
      </summary>
      <div className="vstack gap-2">
        <NotesPanel
          notes={notes}
          host={p.host}
          none={t('notes.noneForeman')}
          openChat={openChat}
        />
      </div>
    </details>
  )
}

// What the foreman kept of the human's words at a task a moment ago: under the questions, each with its way back.
// task: the task's title, how it stands and its card, while it is on the line; changed: useNotes'.
export function JustKept({
  client,
  p,
  again,
  task,
  changed,
}: {
  client: WsClient
  p: { host: string; id: ProjectId }
  again: string // useNotes'
  task: (key: string) => { title: string; word: string; open: () => void } | undefined
  changed: () => void
}) {
  const notes = useNotes(client.call, p.host, foremanOwner(p.id), again, changed)
  return justKept(notes.v?.notes ?? []).map((n) => {
    const x = task(n.task!)
    return (
      <article
        key={n.id}
        className="card"
      >
        <div className="spread">
          {x ? (
            <button
              className="link"
              title={n.task}
              onClick={x.open}
            >
              {x.title}
            </button>
          ) : (
            <span>{n.task}</span>
          )}
          {x && <span className="muted">{x.word}</span>}
        </div>
        <div className="fac-q">
          <p>{n.text}</p>
          <div className="hstack">
            <span className="grow muted">{t('notes.kept')}</span>
            {!isRemote && (
              <button
                className="btn sm"
                onClick={() => void forget(notes, n)}
              >
                {t('notes.forget')}
              </button>
            )}
          </div>
        </div>
      </article>
    )
  })
}
