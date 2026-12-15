import { useEffect, useRef } from 'react'

import { readFactory, readReady, readReviews, useFactoryLists } from '../../client/factory-reads.ts'
import { refusalText, whyLine } from '../../client/lane.ts'
import { ticketParams } from '../../client/new-ws.ts'
import { notify } from '../../client/notices.ts'
import { readyDoc } from '../../client/ready.ts'
import { type ChatPlace, state, wsLabel } from '../../client/store.ts'
import { type Changed, fileOf, parseFile, saveTicket, type Rel } from '../../client/ticket-edit.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { sameTicket } from '../../protocol.ts'
import { type Project } from '../../protocol.ts'
import { type Tickets, type TicketView, type Ticket, decomposeDraft } from '../../tickets.ts'
import { cardOf, type Lists, type Line, lanePop } from '../items/lane-pop.ts'
import { type Pop } from '../items/pop.ts'
import { roundsFor } from '../lane.ts'
import { connectedHosts, run, findProject, wsId } from '../nav.ts'
import { type Away } from './use-away.ts'
import { type ChatForm } from './use-form.tsx'
import { type Links } from './use-links.ts'
import { type Nav } from './use-nav.ts'

type TicketsModel = Pick<Nav, 'focusOn' | 'later' | 'pickWs' | 'pop' | 'popRef' | 'setPop' | 'setWsPick' | 'tabTo'>
  & Pick<Links, 'openLink'>
  & Pick<Away, 'suspended'>
  & Pick<ChatForm, 'openForm'> & { call: Client['call']; client: Client; tickets: Tickets }
// Tickets: a ticket's page (its lane, kept fresh while open), its edits, the readiness card, a workspace from one.
export function useTickets(m: TicketsModel) {
  const {
    call,
    client,
    focusOn,
    openForm,
    openLink,
    later,
    pickWs,
    pop,
    popRef,
    setPop,
    setWsPick,
    suspended,
    tabTo,
    tickets,
  } = m
  // →/t: a ticket's page (lane.ts), a popup over the one it was opened from (esc back): its factory item read from
  // every connected host's line. o opens it in the browser, s (start: the T list's) as enter there, b the first open
  // blocker's page, c the item's chat, f (the factory's lab on; line: the project it is read in) its readiness card; the
  // needs-you bar's keys answer it in place, and the page is read again.
  const factoryLists = () =>
    Promise.all(
      connectedHosts().map((h) =>
        readFactory(call, h).then(
          (r) => ({ h, r }),
          () => null,
        ),
      ),
    ).then((ls) => ls.filter((x) => x !== null))
  const roundsOf = (lists: Lists, k: string) =>
    roundsFor(lists, k, (h, p) => readReviews(call, h, p), cardOf(k).projects)
  // Under the menu whose row asked for it (closed by now), or the popup open now; again: in its own place (keep).
  async function showTicket(
    k: string,
    origin?: string,
    start?: () => unknown,
    line?: Line,
    keep?: { up?: Pop },
    tracker?: Ticket['tracker'],
  ) {
    const l = later(),
      up = keep ? keep.up : l.up
    const [v, lists] = await Promise.all([tickets.view(k, origin, false, tracker), factoryLists()])
    shown.current = lists
    const reviews = await roundsOf(lists, k)
    l.open(
      lanePop(
        { k, origin, start, up, v, lists, at: Date.now(), line, reviews },
        { showTicket, toLine, editTicket, saveLinks, roundsOf, openLink, tabTo, setPop, call, run, popRef, tickets },
      ),
    )
  }
  // f on a ticket: the readiness card (factory.ready), the app's as markdown; p puts the ready ones on the line by key
  // alone, none ready: no p.
  async function toLine(line: Line, k: string) {
    const { up, open } = later(),
      r = await readReady(call, line.host, line.project, k)
    const ready = r.rows.filter((x) => x.ready),
      put = async () => {
        const unready: string[] = [] // left at the gate by a fact only enqueue checks (a blocker cycle)
        for (const x of ready)
          (
            await call(line.host, 'factory.enqueue', { project: line.project, key: x.key }).catch((e: unknown) =>
              Promise.reject(new Error(`${x.key}: ${refusalText(x.key, e)}`)),
            )
          ).items.forEach((i) => i.notReady && unready.push(`${i.key}: ${whyLine(i.why)}`))
        notify(
          unready.length
            ? unready.join('; ')
            : `✓ ${ready.map((x) => x.key).join(', ')} · ${t('factory.state.queued')}`,
        )
      }
    open({
      k: 'choose',
      at: Date.now(),
      up,
      title: t('factory.enqueue'),
      text: `${r.key} ${r.title}`,
      note: t('factory.ready.settings'),
      doc: readyDoc(r, `${findProject(line.host, line.project)?.name ?? line.project} · ${line.host}`),
      hint: `↑↓ ${t('factory.scroll')}${ready.length ? ` · p ${r.epic ? t('factory.ready.putAll', { n: ready.length }) : t('factory.ready.put')}` : ''}`,
      opts: ready.length ? { p: () => run(put()) } : {},
    })
  }
  // e on a ticket (client/ticket-edit.ts): the ticket as one file in a blob on host, $VISUAL on it there (the changes
  // view's editor path), read back: the first line the title, the rest the description. Empty: canceled; changed in
  // the tracker since v was read: nothing written, what changed said.
  const editOps = { view: tickets.view, edit: tickets.edit, move: tickets.moveTo, link: tickets.link }
  const saidChanged = (key: string, c: Changed[]) =>
    notify(t('ticket.changed', { key, fields: c.map((x) => t(`ticket.f.${x.field}`)).join(', ') }))
  async function editTicket(host: string | undefined, v: TicketView, origin?: string) {
    if (!host) return void notify(t('tui.noHost'))
    const { token, path } = await call(host, 'blob.write', {
      offset: 0,
      data: Buffer.from(fileOf(v)).toString('base64'),
    })
    await suspended(() => client.interactive(host, ['sh', '-lc', 'exec ${VISUAL:-${EDITOR:-vi}} "$1"', 'sh', path]))
    const parts: string[] = []
    for (let eof = false, off = 0; !eof;) {
      const r = await call(host, 'blob.read', { token, offset: off })
      ;(parts.push(r.data), (eof = r.eof), (off += Buffer.from(r.data, 'base64').length))
    }
    const e = parseFile(Buffer.concat(parts.map((x) => Buffer.from(x, 'base64'))).toString(), v.body)
    if (!e?.title) return void notify(t('ticket.editCanceled')) // empty, or no title line
    const r = await saveTicket(editOps, v, e, origin)
    if ('changed' in r) return saidChanged(v.ticket.key, r.changed)
    notify(r.wrote.length ? `✓ ${t('ticket.saved', { key: v.ticket.key })}` : t('ticket.unchanged'))
  }
  // l's one link change, held to v as e's edit is
  async function saveLinks(v: TicketView, links: Record<Rel, string[]>, origin?: string) {
    const r = await saveTicket(editOps, v, { title: v.ticket.title, body: v.body, links }, origin)
    if ('changed' in r) return saidChanged(v.ticket.key, r.changed)
    notify(r.wrote.length ? `✓ ${t('ticket.saved', { key: v.ticket.key })}` : t('ticket.unchanged'))
  }
  // An open ticket page follows its line (factory-reads.ts): answered anywhere (here, the app, the CLI), its needs-you
  // goes; its review rounds follow the PR (hostd caches them a minute: the fallback read is often enough). A failed
  // read keeps the host's list till the domain drops it. The lists it was built on do not build it again: a page put in
  // its place drops a load started on it (later).
  const relisting = pop?.k === 'choose' && !!pop.relist
  const lists = useFactoryLists(client, connectedHosts(), relisting)
  const shown = useRef<Lists>([]) // the lists the open page was built on
  useEffect(() => {
    if (pop?.k !== 'choose' || !pop.relist) return
    const ls = Object.entries(lists).map(([h, r]) => ({ h, r }))
    if (ls.length === shown.current.length && ls.every((x, n) => x.r === shown.current[n]!.r)) return
    shown.current = ls
    let live = true
    void pop.relist(ls).then((p) => live && setPop((m) => (m === pop ? p : m)))
    return () => void (live = false)
  }, [lists])
  // Its own branch (Linear's) or <branchPrefix>eng-123-title (ticketParams); then the new-chat form with the ticket as
  // the message (its key and title), to read and send.
  // breakdown (tab): a draft to break it into tickets, in the ticket's workspace if one has it.
  // to: a new chat's place (n's ticket source): the form there, the workspace made as the chat starts.
  async function fromTicket(
    host: string,
    p: Project,
    x: Ticket,
    breakdown = false,
    to?: (at: ChatPlace, label: string, prompt: string) => unknown,
  ) {
    const held = state.hosts
      .find((h) => h.name === host)
      ?.workspaces.find((w) => w.projectId === p.id && !w.archivedAt && sameTicket(w.ticket, x))
    if (held && !breakdown && !to) return (pickWs(wsId(host, held.id)), focusOn('ws'))
    const view = async () =>
      breakdown
        ? await tickets
            .view(x.key, p.approvedOrigin ?? undefined, false, x.tracker)
            .catch(() => ({ ticket: x, body: '', comments: [] }))
        : undefined
    // its key and title: the agent reads it with ticket_get, the chat's task box shows it (no pasted copy)
    const draft = (v?: Parameters<typeof decomposeDraft>[0]) =>
      v ? decomposeDraft(v) : t('lane.startDraft', { key: x.key, title: x.title })
    if (to)
      return to(
        held ? { k: 'workspace', id: held.id } : { k: 'create', params: { mode: 'worktree', ...ticketParams(x) } },
        held ? wsLabel(held) : x.key,
        draft(await view()),
      )
    const w = held ?? (await call(host, 'workspace.create', { project: p.id, mode: 'worktree', ...ticketParams(x) }))
    const v = await view()
    setWsPick(wsId(host, w.id))
    openForm('new', { host, id: w.id }, draft(v))
  }

  return { roundsOf, showTicket, toLine, editTicket, saveLinks, fromTicket }
}
export type TicketOps = ReturnType<typeof useTickets>
