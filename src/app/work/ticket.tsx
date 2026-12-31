/** @jsxImportSource react */
// A ticket's acts and its edit form, on the Work item page and the phone.
import { useState, type KeyboardEvent } from 'react'

import { notify } from '../../client/notices.ts'
import { bodyOf, linksOfView, saveTicket, splitBody, type Changed, type Rel } from '../../client/tickets/edit.ts'
import { TICKET_KEY } from '../../client/tickets/links.ts'
import { kindName, t } from '../../i18n/index.ts'
import { otherRepo, readyRowOf, type Ticket, type TicketView } from '../../trackers/shared.ts'
import type { WsClient } from '../app-types.ts'
import { factRows } from '../fact-list.tsx'
import { kbd, modEnter } from '../keys.ts'
import { useLoad } from '../settings/kit.tsx'
import { Select } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'

// The ticket's own acts, the phone's too (serve --remote allows these): a move to one of its tracker's statuses, a
// comment, a new ticket (title, body, a parent: this one unless changed). done: the page reads the ticket again.
export function TicketActs({
  client,
  k,
  tracker,
  origin,
  at,
  done,
  open,
}: {
  client: WsClient
  k: string
  tracker: Ticket['tracker']
  origin?: string
  at: string
  done: () => unknown
  open: (key: string) => void
}) {
  const [sts] = useLoad(() => client.tickets.statuses(k, origin, tracker), [k, origin, at, tracker])
  const [text, setText] = useState('')
  const [draft, setDraft] = useState<{ title: string; body: string; parent: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const go = <T,>(p: Promise<T>, ok: (r: T) => void) => (
    setBusy(true),
    void p.then(ok, (e) => notify(e)).finally(() => setBusy(false))
  )
  const set = (f: 'title' | 'body' | 'parent') => (e: { target: { value: string } }) =>
    setDraft((d) => d && { ...d, [f]: e.target.value })
  return (
    <div
      className="wi-tacts"
      data-ticket-acts
    >
      <h4>{t('ticket.acts')}</h4>
      <label className="r">
        <span className="meta">{t('ticket.moveTo')}</span>
        <Select
          label={t('ticket.moveTo')}
          value=""
          disabled={busy || !sts?.length}
          onChange={(v) =>
            v
            && go(
              client.tickets.move(k, v, origin, tracker),
              (r) => (notify(t('ticket.moved', { key: k, state: r.state }), 'ok'), done()),
            )
          }
          options={[
            { value: '', label: at },
            ...(sts?.filter((s) => s.name !== at).map((s) => ({ value: s.id, label: s.name })) ?? []),
          ]}
        />
      </label>
      <textarea
        className="textarea"
        rows={3}
        value={text}
        aria-label={t('ticket.comment')}
        placeholder={t('ticket.commentPlaceholder')}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="r">
        <button
          className="btn sm"
          aria-expanded={!!draft}
          onClick={() => setDraft(draft ? null : { title: '', body: '', parent: k })}
        >
          {t('ticket.new')}
        </button>
        <span className="grow" />
        <button
          className="btn sm solid"
          disabled={busy || !text.trim()}
          onClick={() =>
            go(
              client.tickets.comment(k, text, origin, tracker),
              () => (setText(''), notify(t('ticket.commented', { key: k }), 'ok'), done()),
            )
          }
        >
          {t('ticket.comment')}
        </button>
      </div>
      {draft && (
        <div
          className="wi-tnew"
          data-ticket-new
        >
          <input
            className="input"
            value={draft.title}
            aria-label={t('ticket.newTitle')}
            placeholder={t('ticket.newTitle')}
            onChange={set('title')}
          />
          <textarea
            className="textarea"
            rows={4}
            value={draft.body}
            aria-label={t('ticket.newBody')}
            placeholder={t('ticket.newBody')}
            onChange={set('body')}
          />
          <label className="r">
            <span className="meta">{t('ticket.parent')}</span>
            <input
              className="input mono"
              value={draft.parent}
              aria-label={t('ticket.parent')}
              placeholder={t('ticket.noParent')}
              onChange={set('parent')}
            />
          </label>
          <div className="r">
            <span className="grow" />
            <button
              className="btn sm solid"
              disabled={busy || !draft.title.trim()}
              onClick={() =>
                go(
                  client.tickets.create(
                    {
                      title: draft.title,
                      body: draft.body,
                      ...(draft.parent.trim() && { parent: draft.parent.trim() }),
                    },
                    origin,
                  ),
                  (r) => (setDraft(null), notify(t('ticket.made', { key: r.key }), 'ok'), open(r.key)),
                )
              }
            >
              {t('ticket.create')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// Edit (E): the ticket page as a form, the owner's own (no gate): title, Kind (the project's kinds), criteria as rows,
// the rest of the description as Markdown, status, links (add blocked by or relates, remove). The factory's readiness
// facts follow the form. Save (⌘↵, client/tickets/edit.ts saveTicket): the ticket changed in the tracker since v was
// read, nothing is written and what changed shows; else done. onLine: the key's state on the line, "" free.
export function TicketEdit({
  client,
  v,
  origin,
  kinds,
  onLine,
  close,
  done,
}: {
  client: WsClient
  v: TicketView
  origin?: string
  kinds: string[]
  onLine: string
  close: () => void
  done: () => void
}) {
  const [s0] = useState(() => splitBody(v.body))
  const [title, setTitle] = useState(v.ticket.title)
  const [kind, setKind] = useState(s0.kind)
  const [crits, setCrits] = useState(s0.crits)
  const [rest, setRest] = useState(s0.rest)
  const [status, setStatus] = useState('') // a status id; "": as it is
  // the relations wanted, a key once per how; a removed one alone goes (saveTicket makes the others to its key again)
  const [rels, setRels] = useState<{ key: string; rel: Rel }[]>(() =>
    Object.entries(linksOfView(v)).flatMap(([rel, ks]) => ks.map((key) => ({ key, rel: rel as Rel }))),
  )
  const [read, setRead] = useState<Record<string, Ticket>>({}) // a blocker added here, as the tracker gave it
  const [add, setAdd] = useState<{ rel: 'blockedBy' | 'related'; key: string }>({ rel: 'blockedBy', key: '' })
  const [changed, setChanged] = useState<Changed[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [sts] = useLoad(
    () => client.tickets.statuses(v.ticket.key, origin, v.ticket.tracker),
    [v.ticket.key, origin, v.ticket.tracker],
  )
  const body = bodyOf(v.body, kind, crits, rest),
    st = sts?.find((x) => x.id === status)
  const known = new Map([...(v.blockedBy ?? []), ...(v.related ?? []), ...Object.values(read)].map((x) => [x.key, x]))
  const blocked = rels
    .filter((l) => l.rel === 'blockedBy')
    .map((l) => known.get(l.key) ?? ({ key: l.key, state: '', category: 'todo' } as Ticket)) // a new one: open till read
  const row = readyRowOf(
    {
      ...v,
      body,
      ticket: { ...v.ticket, title, ...(st && { state: st.name, category: st.category }) },
      blockedBy: blocked,
    },
    kinds,
    onLine,
  )
  const ks = kind && !kinds.includes(kind) ? [...kinds, kind] : kinds
  const save = () => {
    if (busy || !title.trim()) return
    setBusy(true)
    const of = (r: Rel) => rels.filter((l) => l.rel === r).map((l) => l.key)
    const e = {
      title,
      body,
      ...(status && { status }),
      links: { blockedBy: of('blockedBy'), related: of('related'), blocks: of('blocks') },
    }
    void saveTicket(client.tickets, v, e, origin)
      .then(
        (r) => {
          if ('changed' in r) return setChanged(r.changed)
          if (r.wrote.length) notify(t('ticket.saved', { key: v.ticket.key }), 'ok')
          done()
        },
        (x) => notify(x),
      )
      .finally(() => setBusy(false))
  }
  const addLink = () => {
    const k = add.key.trim().toUpperCase()
    if (!TICKET_KEY.test(k) || k === v.ticket.key.toUpperCase()) return notify(t('ticket.badKey'), 'error')
    ;(setRels((ls) => [...ls.filter((l) => l.key !== k || l.rel !== add.rel), { key: k, rel: add.rel }]),
      setAdd({ ...add, key: '' }))
    // its state for the readiness facts: open till read, a done or canceled one no blocker
    if (add.rel === 'blockedBy' && !known.has(k))
      void client.tickets.view(k, origin, false, v.ticket.tracker).then(
        (x) => setRead((m) => ({ ...m, [k]: { ...x.ticket, key: k } })),
        () => {},
      )
  }
  const keys = (e: KeyboardEvent) => {
    if (modEnter(e)) (e.preventDefault(), save())
    else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close())
  }
  return (
    <div
      className="wi-edit"
      data-ticket-edit
      onKeyDown={keys}
    >
      <div className="r">
        <h4>{t('ticket.editing')}</h4>
        <span className="grow" />
        <button
          className="btn sm"
          onClick={close}
        >
          {t('ticket.cancel')} <kbd>esc</kbd>
        </button>
        <button
          className="btn sm solid"
          disabled={busy || !title.trim()}
          onClick={save}
        >
          {t('ticket.save')} <kbd>{kbd('↵')}</kbd>
        </button>
      </div>
      {changed && (
        <div
          className="needs"
          data-changed={changed.map((x) => x.field).join(' ')}
        >
          <span className="badge line accent">{t('ticket.changedTitle')}</span>
          <div className="w">
            <ul>
              {changed.map((x) => (
                <li key={x.field}>
                  <b>{t(`ticket.f.${x.field}`)}</b>
                  {x.field === 'body' ? (
                    ''
                  ) : (
                    <>
                      {' '}
                      <span className="muted">{x.was || '—'}</span> → {x.now || '—'}
                    </>
                  )}
                </li>
              ))}
            </ul>
            <span className="muted">{t('ticket.changedNote')}</span>
          </div>
        </div>
      )}
      <label className="f">
        <span className="meta">{t('ticket.newTitle')}</span>
        <input
          className="input"
          value={title}
          aria-label={t('ticket.newTitle')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="f">
        <span className="meta">{t('ticket.kind')}</span>
        <Select
          label={t('ticket.kind')}
          value={kind}
          onChange={setKind}
          options={[{ value: '', label: t('ticket.noKind') }, ...ks.map((k) => ({ value: k, label: kindName(k) }))]}
        />
      </label>
      <div className="f">
        <span className="meta">{t('page.criteriaTitle')}</span>
        {crits.map((c, j) => (
          <div
            key={j}
            className="crow"
            data-crow={j}
          >
            <span className="muted mono">{j + 1}</span>
            <input
              className="input"
              value={c}
              aria-label={t('ticket.criterion', { n: j + 1 })}
              onChange={(e) => setCrits((cs) => cs.map((x, i) => (i === j ? e.target.value : x)))}
            />
            <IconButton
              icon="trash"
              label={t('ticket.remove')}
              onClick={() => setCrits((cs) => cs.filter((_, i) => i !== j))}
            />
          </div>
        ))}
        <button
          className="btn sm ghost"
          onClick={() => setCrits((cs) => [...cs, ''])}
        >
          + {t('ticket.addCriterion')}
        </button>
      </div>
      <label className="f">
        <span className="meta">{t('ticket.newBody')}</span>
        <textarea
          className="textarea"
          rows={9}
          value={rest}
          aria-label={t('ticket.newBody')}
          onChange={(e) => setRest(e.target.value)}
        />
        <span className="muted">{t('ticket.bodyNote')}</span>
      </label>
      <label className="f">
        <span className="meta">{t('ticket.status')}</span>
        <Select
          label={t('ticket.status')}
          value={status}
          disabled={!sts?.length}
          onChange={setStatus}
          options={[
            { value: '', label: v.ticket.state },
            ...(sts?.filter((s) => s.name !== v.ticket.state).map((s) => ({ value: s.id, label: s.name })) ?? []),
          ]}
        />
      </label>
      <div className="f">
        <span className="meta">{t('page.links')}</span>
        <div className="links">
          {rels.map((l) => (
            <button
              key={`${l.rel} ${l.key}`}
              className="chip"
              data-elink={`${l.rel} ${l.key}`}
              disabled={otherRepo(l.key)}
              title={otherRepo(l.key) ? t('ticket.otherRepo') : t('ticket.remove')}
              onClick={() => setRels((ls) => ls.filter((x) => x !== l))}
            >
              <span>
                {t(
                  l.rel === 'blockedBy' ? 'ticket.blockedBy' : l.rel === 'related' ? 'ticket.related' : 'ticket.blocks',
                )}
              </span>
              <b className="mono">{l.key}</b>
              {!otherRepo(l.key) && ' ×'}
            </button>
          ))}
        </div>
        <div className="r">
          <Select
            label={t('ticket.linkKind')}
            value={add.rel}
            onChange={(rel) => setAdd({ ...add, rel })}
            options={[
              { value: 'blockedBy' as const, label: t('ticket.blockedBy') },
              { value: 'related' as const, label: t('ticket.related') },
            ]}
          />
          <input
            className="input mono"
            value={add.key}
            aria-label={t('ticket.linkKey')}
            placeholder={t('ticket.linkKey')}
            onChange={(e) => setAdd({ ...add, key: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && !modEnter(e) && addLink()}
          />
          <button
            className="btn sm"
            disabled={!add.key.trim()}
            onClick={addLink}
          >
            {t('ticket.addLink')}
          </button>
        </div>
      </div>
      <div
        className="f"
        data-readiness
      >
        <span className="meta">{t('ticket.readiness')}</span>
        {factRows(row.facts.filter((f) => f.id !== 'factory'))}
      </div>
    </div>
  )
}
