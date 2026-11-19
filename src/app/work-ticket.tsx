/** @jsxImportSource react */
// A ticket's acts and its edit form, on the Work item page and the phone.
import { useState, type KeyboardEvent } from 'react'

import { factMark, factText } from '../client/ready.ts'
import { notify, notifyError } from '../client/store.ts'
import { bodyOf, linksOfView, saveTicket, splitBody, type Changed, type Rel } from '../client/ticket-edit.ts'
import { TICKET_KEY } from '../client/ticket-links.ts'
import { kindName, t } from '../i18n/index.ts'
import { readyRowOf, type Ticket, type TicketView } from '../tickets-shared.ts'
import type { Client } from './modals.tsx'
import { useLoad } from './settings-kit.tsx'
import { IconButton } from './ui/ui.tsx'

// The ticket's own acts, the phone's too (serve --remote allows these): a move to one of its tracker's statuses, a
// comment, a new ticket (title, body, a parent: this one unless changed). done: the page reads the ticket again.
export function TicketActs({
  client,
  k,
  origin,
  at,
  done,
  open,
}: {
  client: Client
  k: string
  origin?: string
  at: string
  done: () => unknown
  open: (key: string) => void
}) {
  const [sts] = useLoad(() => client.tickets.statuses(k, origin), [k, origin, at])
  const [text, setText] = useState('')
  const [draft, setDraft] = useState<{ title: string; body: string; parent: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const go = <T,>(p: Promise<T>, ok: (r: T) => void) => (
    setBusy(true),
    void p.then(ok, (e) => notifyError(e)).finally(() => setBusy(false))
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
        <span className="lab">{t('ticket.moveTo')}</span>
        <select
          aria-label={t('ticket.moveTo')}
          value=""
          disabled={busy || !sts?.length}
          onChange={(e) =>
            e.target.value
            && go(
              client.tickets.move(k, e.target.value, origin),
              (r) => (notify(t('ticket.moved', { key: k, state: r.state }), 'ok'), done()),
            )
          }
        >
          <option value="">{at}</option>
          {sts
            ?.filter((s) => s.name !== at)
            .map((s) => (
              <option
                key={s.id}
                value={s.id}
              >
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <textarea
        rows={3}
        value={text}
        aria-label={t('ticket.comment')}
        placeholder={t('ticket.commentPlaceholder')}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="r">
        <button
          className="sm"
          aria-expanded={!!draft}
          onClick={() => setDraft(draft ? null : { title: '', body: '', parent: k })}
        >
          {t('ticket.new')}
        </button>
        <span className="grow" />
        <button
          className="sm primary"
          disabled={busy || !text.trim()}
          onClick={() =>
            go(
              client.tickets.comment(k, text, origin),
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
            value={draft.title}
            aria-label={t('ticket.newTitle')}
            placeholder={t('ticket.newTitle')}
            onChange={set('title')}
          />
          <textarea
            rows={4}
            value={draft.body}
            aria-label={t('ticket.newBody')}
            placeholder={t('ticket.newBody')}
            onChange={set('body')}
          />
          <label className="r">
            <span className="lab">{t('ticket.parent')}</span>
            <input
              className="mono"
              value={draft.parent}
              aria-label={t('ticket.parent')}
              placeholder={t('ticket.noParent')}
              onChange={set('parent')}
            />
          </label>
          <div className="r">
            <span className="grow" />
            <button
              className="sm primary"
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
// facts follow the form. Save (⌘↵, client/ticket-edit.ts saveTicket): the ticket changed in the tracker since v was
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
  client: Client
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
  const [sts] = useLoad(() => client.tickets.statuses(v.ticket.key, origin), [v.ticket.key, origin])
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
        (x) => notifyError(x),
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
      void client.tickets.view(k, origin).then(
        (x) => setRead((m) => ({ ...m, [k]: { ...x.ticket, key: k } })),
        () => {},
      )
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), save())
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
          className="sm"
          onClick={close}
        >
          {t('ticket.cancel')} <kbd>esc</kbd>
        </button>
        <button
          className="sm primary"
          disabled={busy || !title.trim()}
          onClick={save}
        >
          {t('ticket.save')} <kbd>⌘↵</kbd>
        </button>
      </div>
      {changed && (
        <div
          className="needs"
          data-changed={changed.map((x) => x.field).join(' ')}
        >
          <span className="tag need">{t('ticket.changedTitle')}</span>
          <div className="w">
            <ul className="small">
              {changed.map((x) => (
                <li key={x.field}>
                  <b>{t(`ticket.f.${x.field}`)}</b>
                  {x.field === 'body' ? (
                    ''
                  ) : (
                    <>
                      {' '}
                      <span className="dim">{x.was || '—'}</span> → {x.now || '—'}
                    </>
                  )}
                </li>
              ))}
            </ul>
            <span className="dim small">{t('ticket.changedNote')}</span>
          </div>
        </div>
      )}
      <label className="f">
        <span className="lab">{t('ticket.newTitle')}</span>
        <input
          value={title}
          aria-label={t('ticket.newTitle')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="f">
        <span className="lab">{t('ticket.kind')}</span>
        <select
          aria-label={t('ticket.kind')}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">{t('ticket.noKind')}</option>
          {ks.map((k) => (
            <option
              key={k}
              value={k}
            >
              {kindName(k)}
            </option>
          ))}
        </select>
      </label>
      <div className="f">
        <span className="lab">{t('page.criteriaTitle')}</span>
        {crits.map((c, j) => (
          <div
            key={j}
            className="crow"
            data-crow={j}
          >
            <span className="dim mono">{j + 1}</span>
            <input
              value={c}
              aria-label={t('ticket.criterion', { n: j + 1 })}
              onChange={(e) => setCrits((cs) => cs.map((x, i) => (i === j ? e.target.value : x)))}
            />
            <IconButton
              icon="x"
              label={t('ticket.remove')}
              onClick={() => setCrits((cs) => cs.filter((_, i) => i !== j))}
            />
          </div>
        ))}
        <button
          className="sm ghost"
          onClick={() => setCrits((cs) => [...cs, ''])}
        >
          + {t('ticket.addCriterion')}
        </button>
      </div>
      <label className="f">
        <span className="lab">{t('ticket.newBody')}</span>
        <textarea
          rows={9}
          value={rest}
          aria-label={t('ticket.newBody')}
          onChange={(e) => setRest(e.target.value)}
        />
        <span className="dim small">{t('ticket.bodyNote')}</span>
      </label>
      <label className="f">
        <span className="lab">{t('ticket.status')}</span>
        <select
          aria-label={t('ticket.status')}
          value={status}
          disabled={!sts?.length}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{v.ticket.state}</option>
          {sts
            ?.filter((s) => s.name !== v.ticket.state)
            .map((s) => (
              <option
                key={s.id}
                value={s.id}
              >
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <div className="f">
        <span className="lab">{t('page.links')}</span>
        <div className="links">
          {rels.map((l) => (
            <button
              key={`${l.rel} ${l.key}`}
              className="bchip"
              data-elink={`${l.rel} ${l.key}`}
              title={t('ticket.remove')}
              onClick={() => setRels((ls) => ls.filter((x) => x !== l))}
            >
              <span>
                {t(
                  l.rel === 'blockedBy' ? 'ticket.blockedBy' : l.rel === 'related' ? 'ticket.related' : 'ticket.blocks',
                )}
              </span>
              <b className="mono">{l.key}</b> ×
            </button>
          ))}
        </div>
        <div className="r">
          <select
            aria-label={t('ticket.linkKind')}
            value={add.rel}
            onChange={(e) => setAdd({ ...add, rel: e.target.value as 'blockedBy' | 'related' })}
          >
            <option value="blockedBy">{t('ticket.blockedBy')}</option>
            <option value="related">{t('ticket.related')}</option>
          </select>
          <input
            className="mono"
            value={add.key}
            aria-label={t('ticket.linkKey')}
            placeholder={t('ticket.linkKey')}
            onChange={(e) => setAdd({ ...add, key: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && !e.metaKey && !e.ctrlKey && addLink()}
          />
          <button
            className="sm"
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
        <span className="lab">{t('ticket.readiness')}</span>
        <ul className="fac-dor">
          {row.facts
            .filter((f) => f.id !== 'factory')
            .map((f) => {
              const x = factText(f)
              return (
                <li
                  key={f.id}
                  data-fact={f.id}
                  data-ok={f.ok}
                  data-wait={factMark(f) === '⧗' || undefined}
                >
                  <b>{factMark(f)}</b>
                  <span>{x.label}</span>
                  <span className="dim">{x.text}</span>
                </li>
              )
            })}
        </ul>
      </div>
    </div>
  )
}
