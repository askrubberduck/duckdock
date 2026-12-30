/** @jsxImportSource react */
// Settings › Hosts: an open group's folders, the same on all its hosts (client/folders.ts). A row tells a folder's path
// and how many machines have it in sync, and opens to its one form: the common path, the patterns left out, and each
// machine's own path beside its state.
import { useContext, useEffect, useState } from 'react'

import {
  dropAsk,
  fileFacts,
  folderActs,
  type FolderConflict,
  type FolderEdit,
  type FolderFile,
  type FolderMachine,
  type FolderRow,
  type Folders,
  type FolderVersion,
  ignoreOf,
  ownOf,
  versionDiff,
} from '../../client/folders.ts'
import { msg } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import type { GroupId, MachineId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { ConfirmDialog } from '../ui/ui.tsx'
import { Ctx, Err, Field, Leave, Row, type Save, useSave } from './kit.tsx'

type Acts = ReturnType<typeof folderActs>
const NEW = '~/' // a new folder's path field as it opens

export function GroupFolders({
  client,
  id,
  folders,
}: {
  client: Pick<WsClient, 'call'>
  id: GroupId
  folders: Folders
}) {
  const acts = folderActs(client.call)
  const c = useContext(Ctx)
  const s = useSave()
  const [adding, setAdding] = useState<string | null>(null) // the new folder's path as typed
  const [open, setOpen] = useState<string>()
  const rows = folders.of(id)
  const add = () =>
    adding?.trim() && !s.busy && s.go(() => acts.add(id, adding, (name) => (setAdding(null), setOpen(name))))
  return (
    <>
      <Row
        id="group-folders"
        title={t('folders.col')}
        tag={<span className="lab-tag beta">{t('settings.beta')}</span>}
        desc={t('folders.hint')}
      >
        {adding === null && (
          <button
            className="btn ghost sm"
            onClick={() => setAdding(NEW)}
          >
            {t('folders.add')}
          </button>
        )}
      </Row>
      <div className="vstack gap-3">
        {adding !== null && (
          <form
            onSubmit={(e) => (e.preventDefault(), void add())}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), setAdding(null))}
          >
            <Leave
              on={adding.trim() !== NEW}
              discard={() => setAdding(null)}
            />
            <Field
              label={t('folders.path')}
              value={adding}
              set={setAdding}
              hint={folders.joins(id)}
              className="mono"
              name="folder-new"
              spellCheck={false}
              autoFocus
            />
            <div className="ls-acts">
              <span className="grow" />
              <button
                type="button"
                className="btn sm"
                onClick={() => setAdding(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                className="btn solid sm"
                disabled={!adding.trim() || s.busy}
              >
                {t('folders.addGo')}
              </button>
            </div>
          </form>
        )}
        <Err e={s.err} />
        {!!rows.length && (
          <List
            label={t('folders.col')}
            cols="90px minmax(120px, 1.2fr) minmax(200px, 2fr)"
            open={open}
            setOpen={(x) => c.guard(() => setOpen(x))}
          >
            {rows.map((r) => (
              <ListRow
                key={r.name}
                id={r.name}
                name={r.name}
                cells={[
                  r.name,
                  <>
                    <span className="mono">{r.f.path}</span>
                    {r.nOwn > 0 && <span className="xs muted"> {tn('folders.nOwn', r.nOwn)}</span>}
                  </>,
                  r.sum ? (
                    <>
                      <ListStatus {...r.sum} /> {r.note && <span className="chip warn">{r.note}</span>}
                    </>
                  ) : (
                    '—'
                  ),
                ]}
                body={
                  <FolderForm
                    id={id}
                    r={r}
                    acts={acts}
                    hub={folders.hub}
                  />
                }
              />
            ))}
          </List>
        )}
      </div>
    </>
  )
}

// A file in conflict: each version with its size and time, what differs, and the choice.
export function Conflict({
  x,
  s,
  load,
  keep,
}: {
  x: FolderConflict
  s: Save
  load: () => Promise<(FolderFile | null)[]>
  keep: (v: FolderVersion) => Promise<unknown>
}) {
  const can = x.versions.some((v) => v.goes.length)
  const [got, setGot] = useState<{ files?: (FolderFile | null)[]; err?: string }>({})
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    if (can)
      load().then(
        (files) => live && setGot({ files }),
        (e) => live && setGot({ err: msg(e) }),
      )
    return () => void (live = false)
  }, [x.id, can])
  const diff = open && got.files ? versionDiff(got.files) : null
  return (
    <div className="vstack gap-1">
      <div className="hrow">
        <span className="mono folder-file grow">{x.path}</span>
        {got.files?.every(Boolean) && (
          <button
            type="button"
            className="btn ghost sm"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('folders.diff')}
          </button>
        )}
      </div>
      {x.versions.map((v, i) => (
        <div
          key={v.host}
          className="hrow"
        >
          <span className="grow">
            <b className="mono">{v.host}</b>{' '}
            {got.files?.[i] ? (
              <span className="xs muted">{fileFacts(got.files[i])}</span>
            ) : (
              can && !got.err && <span className="xs muted">{t('common.loading')}</span>
            )}
          </span>
          {!!v.goes.length && (
            <button
              type="button"
              className="btn ghost sm"
              aria-label={`${t('folders.keep')}: ${v.host}`}
              disabled={s.busy || (can && !got.files && !got.err)}
              onClick={() => void s.go(() => keep(v))}
            >
              {t('folders.keep')}
            </button>
          )}
        </div>
      ))}
      <Err e={got.err ?? ''} />
      {open && got.files && (
        <div className="output">
          <div className="output-head">
            - {x.versions[0].host} + {x.versions[1].host}
          </div>
          <pre>
            {diff?.map((l, i) => (
              <span
                key={i}
                className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}
              >
                {`${l}\n`}
              </span>
            )) ?? t('folders.noDiff')}
          </pre>
        </div>
      )}
      <span className="xs muted">{t(can ? 'folders.keepHint' : 'folders.conflictsHint')}</span>
    </div>
  )
}

// What is typed stays through a refused save and through the status's reads; untouched, the fields show the folder.
type Draft = { path?: string; ignore?: string; own?: Record<MachineId, string> }
export function FolderForm({ id, r, acts, hub }: { id: GroupId; r: FolderRow; acts: Acts; hub: boolean }) {
  const s = useSave()
  const [draft, setDraft] = useState<Draft>({})
  const [drop, setDrop] = useState(false)
  const [settled, setSettled] = useState<string[]>([]) // the center tells of them till its next look at the disk
  const conflicts = r.conflicts.filter((x) => !settled.includes(x.id))
  const path = draft.path ?? r.f.path,
    ignore = (r.f.ignore ?? []).join('\n'),
    lines = (draft.ignore ?? ignore).split('\n'),
    owns = r.machines.filter((m) => (draft.own?.[m.machine] ?? m.own) !== m.own),
    e: FolderEdit = {
      ...(path !== r.f.path && { path }),
      ...(draft.ignore !== undefined && draft.ignore !== ignore && { ignore: draft.ignore.split('\n') }),
      ...(owns.length && { own: Object.fromEntries(owns.map((m) => [m.machine, ownOf(m, draft.own![m.machine]!)])) }),
    },
    dirty = Object.keys(e).length > 0
  const submit = async () => {
    if (!dirty || s.busy) return
    if (await s.go(() => acts.save(id, r.name, e))) setDraft((d) => (d === draft ? {} : d)) // typed on meanwhile: kept
  }
  const acting = (m: FolderMachine) =>
    (m.out || m.allow) && (
      <span className="hrow">
        {m.out && (
          <button
            type="button"
            className="btn ghost sm"
            disabled={s.busy}
            onClick={() => void s.go(() => acts.leave(id, r.name, m.machine))}
          >
            {t('folders.leave')}
          </button>
        )}
        {m.allow && (
          <button
            type="button"
            className="btn solid sm"
            disabled={s.busy}
            onClick={() => void s.go(() => acts.allow(id, r.name))}
          >
            {t('folders.allow')}
          </button>
        )}
      </span>
    )
  return (
    <form
      className="vstack gap-3"
      onSubmit={(x) => (x.preventDefault(), void submit())}
    >
      <Leave
        on={dirty}
        discard={() => setDraft({})}
      />
      <Err e={s.err} />
      <Field
        label={t('folders.path')}
        value={path}
        set={(v) => setDraft({ ...draft, path: v })}
        hint={t('folders.pathHint')}
        className="mono"
        name="folder-path"
        spellCheck={false}
      />
      <Field
        area
        label={t('folders.ignore')}
        value={draft.ignore ?? ignore}
        set={(v) => setDraft({ ...draft, ignore: v })}
        hint={t('folders.ignoreHint')}
        className="mono"
      />
      {!!r.machines.length && (
        <table className="table folder-hosts">
          <thead>
            <tr>
              <th>{t('agents.col.host')}</th>
              <th>{t('folders.own')}</th>
              <th>{t('agents.col.status')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.machines.map((m) => (
              <tr key={`${m.host}/${m.machine}`}>
                <td>
                  <b className="mono">{m.host}</b>
                  {m.away && <div className="xs muted">{t('folders.out')}</div>}
                </td>
                <td>
                  <input
                    className="input mono"
                    aria-label={t('folders.ownOn', { host: m.host })}
                    placeholder={path}
                    value={draft.own?.[m.machine] ?? m.own}
                    onChange={(x) => setDraft({ ...draft, own: { ...draft.own, [m.machine]: x.target.value } })}
                    spellCheck={false}
                  />
                </td>
                <td className="xs">
                  <ListStatus
                    role={m.role}
                    word={m.word}
                    pulse={m.pulse}
                    hollow={m.hollow}
                  />
                  {m.notes.map((x) => (
                    <div
                      key={x}
                      className="muted"
                    >
                      {x}
                    </div>
                  ))}
                </td>
                <td>{acting(m)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!!conflicts.length && (
        <div className="vstack gap-2">
          <b>{t('folders.conflicts')}</b>
          {conflicts.map((x) => (
            <Conflict
              key={x.id}
              x={x}
              s={s}
              load={() => acts.versions(id, r.name, x)}
              keep={(v) => acts.keep(id, r.name, x.path, v).then(() => setSettled((was) => [...was, x.id]))}
            />
          ))}
        </div>
      )}
      {!!r.problems.length && (
        <div className="vstack gap-2">
          <b>{t('folders.problems')}</b>
          {r.problems.map((x) => (
            <div
              key={`${x.host}/${x.path}`}
              className="hrow"
            >
              <div className="grow">
                <div className="mono folder-file">{x.path}</div>
                <div className="xs muted">
                  {x.host}: {x.error}
                </div>
              </div>
              {!lines.includes(ignoreOf(x.path)) && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() =>
                    setDraft({ ...draft, ignore: [...lines.filter((l) => l.trim()), ignoreOf(x.path)].join('\n') })
                  }
                >
                  {t('folders.exclude')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {r.me && (
        <div>
          <button
            type="button"
            className="btn ghost sm"
            disabled={s.busy}
            onClick={() => void s.go(() => acts.join(id, r.name))}
          >
            {t('folders.join')}
          </button>
          {hub && <span className="xs muted"> {t('folders.hubWill')}</span>}
        </div>
      )}
      {r.copyOn && <span className="xs muted">{t('folders.copy', { host: r.copyOn })}</span>}
      <div className="ls-acts">
        <button
          type="button"
          className="btn danger sm"
          onClick={() => setDrop(true)}
        >
          {t('folders.delete')}
        </button>
        <span className="grow" />
        <button
          className="btn solid sm"
          disabled={!dirty || s.busy}
        >
          {t('common.save')}
        </button>
      </div>
      {drop && (
        <ConfirmDialog
          text={dropAsk(r)}
          close={() => setDrop(false)}
          act={() => s.go(() => acts.drop(id, r.name))}
        />
      )}
    </form>
  )
}
