import type { z } from 'zod'

// A tracker op as an agent, the factory line or the app asks for it: its args parsed at their door, then run.
import { KEY, OP_ARGS, ticketDrafts, type TicketAct } from './params-schema.ts'
import type { TicketDraft, TrackerArgs, TrackerOp, TrackerReply } from './protocol.ts'
import { parse } from './settings-schema.ts'
import type { Tickets } from './tickets.ts'

// edit's and link's args past their parse, as runOp and hostd's factory writes (factory-writes.ts) both take them.
export function editOf(a: z.output<typeof OP_ARGS.edit>) {
  if (a.title === undefined && a.body === undefined) throw new Error('give title, body or both')
  return { ...(a.title !== undefined && { title: a.title.trim() }), ...(a.body !== undefined && { body: a.body }) }
}
export function linkOf(a: z.output<typeof OP_ARGS.link>) {
  const k = a.key.toUpperCase(),
    up = (v?: string[]) => (v ?? []).map((x) => x.toUpperCase()),
    l = { blockedBy: up(a.blockedBy), relates: up(a.relates), unlink: up(a.unlink) }
  if (!l.blockedBy.length && !l.relates.length && !l.unlink.length) throw new Error('give blockedBy, relates or unlink')
  if ([...l.blockedBy, ...l.relates].includes(k)) throw new Error(`${k} can't relate to itself`)
  return l
}

// One tracker op for an agent (hostd's synced trackers, or a client answering tracker.ask). args come from hostd,
// which filled key and origin; parsed again here, by the op's own schema (OP_ARGS).
export async function runOp(t: Tickets, op: TrackerOp, raw: TrackerArgs): Promise<TrackerReply> {
  switch (op) {
    case 'get': {
      const a = parse(OP_ARGS.get, raw, ''),
        key = a.key.toUpperCase()
      return a.mapped && !t.mapped(key, a.origin) ? null : t.view(key, a.origin, true, a.tracker) // mapped: as move's
    }
    case 'search': {
      // mapped (the factory line's intake): the repo's mapped tracker's tickets only, none unmapped
      const a = parse(OP_ARGS.search, raw, '')
      if (a.mapped && !t.mappedRepo(a.origin)) return null
      const l = await t.list(a.origin, a.query ?? '', true)
      // A listing that already failed stays a TicketList: mapped() throws on a mapped tracker that is not set up.
      return a.mapped && !l.error ? { ...l, tickets: l.tickets.filter((x) => t.mapped(x.key, a.origin)) } : l
    }
    case 'comment': {
      const a = parse(OP_ARGS.comment, raw, '')
      return t.comment(a.key.toUpperCase(), a.text, a.origin, a.mapped === true, a.comment, a.tracker)
    }
    case 'move': {
      const a = parse(OP_ARGS.move, raw, '')
      return t.move(a.key.toUpperCase(), a.state, a.origin, a.mapped === true, a.tracker)
    }
    case 'create': {
      const a = parse(OP_ARGS.create, raw, '')
      return t.create(drafts(raw.items), a.origin, a.mapped === true)
    }
    case 'release': {
      const a = parse(OP_ARGS.release, raw, '')
      if (!a.mapped) throw new Error("release is the factory line's own")
      return t.release(a.key.toUpperCase(), a.version, a.origin)
    }
    case 'edit': {
      const a = parse(OP_ARGS.edit, raw, '')
      return t.edit(
        a.key.toUpperCase(),
        editOf(a),
        a.origin,
        a.was && { title: a.was.title, body: a.was.body },
        a.tracker,
        a.mapped === true,
      )
    }
    case 'link': {
      const a = parse(OP_ARGS.link, raw, '')
      return t.link(a.key.toUpperCase(), linkOf(a), a.origin, a.tracker, a.mapped === true)
    }
  }
  throw new Error(`unknown tracker op ${op}`)
}

// The app's ticket acts (serve; serve --remote, a paired device's too), parsed where serve reads them (ticketActs in
// serve-schema.ts's toServe): where a ticket can move, a comment on it, a move to one of those, a new ticket (title,
// body, an existing parent), the owner's edit of its title and description and of its links (client/ticket-edit.ts, as
// an agent's ticket_edit and ticket_link without the question). No other tracker write.
export async function ticketAct(t: Tickets, a: TicketAct): Promise<unknown> {
  switch (a.op) {
    case 'ticket.statuses':
      return t.statuses(a.key.toUpperCase(), a.origin, a.tracker)
    case 'ticket.comment':
      return t.comment(a.key.toUpperCase(), a.text, a.origin, false, undefined, a.tracker)
    case 'ticket.move':
      return t.moveTo(a.key.toUpperCase(), a.status, a.origin, a.tracker)
    case 'ticket.create': {
      const [item] = drafts([
        { ref: 'new', title: a.title, body: a.body ?? '', ...(a.parent !== undefined && { parent: a.parent }) },
      ])
      const r = await t.create([item!], a.origin)
      if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
      return r.created[0]
    }
    case 'ticket.edit':
      return runOp(t, 'edit', {
        tracker: a.tracker,
        key: a.key,
        origin: a.origin,
        title: a.title,
        body: a.body,
        was: a.was,
      })
    case 'ticket.link':
      return runOp(t, 'link', {
        tracker: a.tracker,
        key: a.key,
        origin: a.origin,
        blockedBy: a.blockedBy,
        relates: a.relates,
        unlink: a.unlink,
      })
  }
}

// create's items, parsed (ticketDrafts), refs and keys in any case: refs unique, a parent an earlier ref or a ticket
// key no item names as its ref; blockedBy and relates any other item's ref or such a key.
export function drafts(v: unknown): TicketDraft[] {
  const items = parse(ticketDrafts, v, 'items')
  const refs = new Map<string, string>(),
    all = new Map(items.map((x) => [x.ref.toUpperCase(), x.ref])) // upper case -> the ref
  return items.map((x, i) => {
    const at = `items[${i}]`
    if (refs.has(x.ref.toUpperCase())) throw new Error(`${at}.ref must be a unique non-empty string`)
    const up = x.parent?.toUpperCase(),
      own = up && refs.get(up)
    if (up !== undefined && !own && (all.has(up) || !KEY.test(up)))
      throw new Error(`${at}.parent must be an earlier item's ref or a ticket key`)
    const rel = (f: 'blockedBy' | 'relates') => {
      const ns = x[f]
      if (ns === undefined) return {}
      return {
        [f]: ns.map((n) => {
          const up = n.toUpperCase(),
            to = all.get(up) ?? (KEY.test(up) ? up : undefined)
          if (!to || up === x.ref.toUpperCase())
            throw new Error(`${at}.${f} must name other items' refs or ticket keys`)
          return to
        }),
      }
    }
    refs.set(x.ref.toUpperCase(), x.ref)
    return {
      ref: x.ref,
      title: x.title.trim(),
      body: x.body,
      ...(x.epic === true && { epic: true }),
      ...(up !== undefined && { parent: own || up }),
      ...rel('blockedBy'),
      ...rel('relates'),
    }
  })
}
