import {
  FACTORY_DEFAULTS as DEFAULTS,
  FACTORY_JUDGMENTS,
  FACTORY_PROTECTED,
  type FactoryLineView,
  type FactoryReady,
  type FactoryReadyRow,
  READY_BLOCKS,
  type Params,
  reviewerPool,
  placeOf,
  isEnd,
} from '../protocol.ts'
import { onLineOf, ticketOpen, readyRowOf, type TicketView } from '../tickets.ts'
import { lineView, pathView, ticketReads, waysView } from './factory-path.ts'
import { wentSo } from './factory-policy-verdict.ts'
import type { ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// What the line shows before a ticket goes on it: its steps and a ticket's way on them, and the readiness card.
export function createLine(cx: Deps, mods: () => Ctx) {
  const { config, db, get, halted, kindsOf, paused, settings, store } = cx
  return {
    api: {
      async line(p: Params<'factory.line'>): Promise<FactoryLineView> {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        const v = lineView(settings.get({ project: p.project })),
          errors = v.errors.map((e) => settings.errorText(p.project, e)),
          c = config(p.project),
          view = { ...v, errors },
          went = (r: ItemRow) => wentSo(r, c ?? DEFAULTS, (round, seat) => cx.verdictOf(r, round, seat))
        if (!p.key) {
          const on = store.listItems(p.project).filter((r) => !r.race && !isEnd(placeOf(r))) // as factory.list has them
          return {
            ...view,
            ways: waysView(
              on.map((r) => ({ r, line: cx.stepsIn(r), went: went(r) })),
              c ?? DEFAULTS,
            ),
          }
        }
        if (!v.steps.length || !c) return view // no line: no way on it
        const key = p.key.toUpperCase(),
          old = get(p.project, key),
          on = old && !isEnd(placeOf(old)) ? old : null,
          // one that ended comes as any other ticket, with its class (put: one class an item)
          r = on ?? {
            ...ticketReads(await mods().readTicket(p.project, key), kindsOf(p.project), c),
            ...(old?.class && { class: old.class, class_by: old.class_by }),
          },
          cap = { paused: paused(p.project), weekSpent: () => mods().weekSpent(p.project) }
        // a run under way has the line it started with
        return {
          ...view,
          item: pathView(
            key,
            r,
            !!on,
            c,
            cap,
            cx.stepsIn({ project: p.project, line: on?.line ?? null }),
            on ? went(on) : undefined,
          ),
        }
      },
      // The readiness card (protocol.ts factory.ready): each row's facts as readOf and put check them, from the ticket now.
      // E1 and E8 are facts too: an unread ticket is a row with them alone; no [factory]: the line shows the defaults.
      async ready(p: Params<'factory.ready'>): Promise<FactoryReady> {
        const proj = db.project(p.project)
        if (!proj) throw new Error(`no project ${p.project}`)
        const conf = proj.git ? config(proj.id) : null,
          c = conf ?? ({ ...DEFAULTS } as NonNullable<typeof conf>)
        const no = !proj.git
          ? `project ${proj.name} is not a git repo`
          : !conf
            ? `project ${proj.name} has no factory settings ([factory] in its settings)`
            : ''
        const read = (k: string) =>
          mods()
            .readTicket(proj.id, k)
            .catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
        const unread = (k: string, e: Error): FactoryReadyRow => ({
          key: k,
          title: '',
          url: '',
          kind: null,
          brief: '',
          blocks: [],
          ready: false,
          facts: [
            { id: 'tracker', ok: false, detail: e.message },
            { id: 'factory', ok: !no, detail: no },
          ],
        })
        const key = p.key.toUpperCase(),
          v = await read(key),
          ks = kindsOf(proj.id, c),
          kinds = Object.keys(ks)
        const rowOf = (t: TicketView | Error, k: string): FactoryReadyRow => {
          if (t instanceof Error) return unread(k, t)
          const old = get(proj.id, k),
            r = readyRowOf(t, kinds, onLineOf(old), no) // at the gate: the human's go is to the line
          const kind = r.kind && kinds.includes(r.kind) ? r.kind : 'code',
            b = mods().blocksOf({
              project: proj.id,
              key: k,
              kind,
              done: ks[kind]!.done,
              prompt: r.brief,
              parent: t.parent?.toUpperCase() ?? null,
              parent_title: (t.parent && t.parentTitle) || null,
            })
          return {
            ...r,
            blocks: READY_BLOCKS.map((id) => ({ id, text: b[id].trim().replace(/^-{3}\s*|\s*-{3}$/g, '') })).filter(
              (x) => x.text,
            ),
          }
        }
        const kids = v instanceof Error ? [] : (v.children ?? []),
          open = kids.filter(ticketOpen)
        const rows = kids.length
          ? await Promise.all(open.map(async (x) => rowOf(await read(x.key.toUpperCase()), x.key.toUpperCase())))
          : [rowOf(v, key)]
        const kind = rows.find((r) => r.kind && kinds.includes(r.kind))?.kind ?? 'code',
          b = mods().builderOf({ project: proj.id, kind, class: get(proj.id, key)?.class ?? null }, c) ?? {
            agent: 'claude' as const,
            why: undefined,
          }
        const queued = store.queuedCount(proj.id)
        // The decide model's latest answer on the key's run at the gate, each question's (null: none asked yet); shadow
        // while its question is not admitted (no decide model: every one).
        const dc = mods().decideOf(proj.id),
          run = get(proj.id, key)?.run
        const judgments = FACTORY_JUDGMENTS.map((id) => {
          const d = run == null ? null : store.gateAnswer(proj.id, key, run, id)
          return {
            id,
            answer: d?.verdict ?? null,
            reason: d ? `p ${(d.p as number).toFixed(2)}` : null,
            shadow: !dc || !mods().admitted(proj.id, id, dc),
          }
        })
        return {
          key,
          title: v instanceof Error ? '' : v.ticket.title,
          epic: kids.length > 0,
          rows,
          judgments,
          line: {
            agent: b.agent,
            model: b.model ?? null,
            route: !!b.why,
            reviewers: reviewerPool(c, b.agent),
            maxTurns: c.maxTurns,
            maxUsd: c.maxUsd,
            wip: c.wip,
            queued,
            gate: c.product && c.product.gate !== false ? c.product.role : null,
            halted: halted(proj.id),
            protected: c.protected ?? FACTORY_PROTECTED,
          },
        }
      },
    },
  }
}
