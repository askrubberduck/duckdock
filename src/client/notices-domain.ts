// The notices domain (eddy): the toasts, oldest first, live and gone. A gone one (dismissed, expired, replaced) stays
// for the history (the app's ⋯ Notices).
// - say: a notice with a cause replaces the live one with that cause (its count goes up if the text is the same).
//   Otherwise the same text and level as the newest notice counts up instead of stacking, unless it has an action of
//   its own (Undo). A call that failed for serve being down counts on serve's standing notice.
// - Expiry: info and ok go after 6 s, an error after 15 s; an error with a cause or an action, or serve's standing one,
//   stays till it goes. A held one (the pointer on its toast) waits, and starts its time again when let go.
// - A host's notices (host:<name>) go when it is connected again or no longer listed; a workspace's (ws:<host>/<id>)
//   when it leaves its host's list (a host off line keeps them: its list is not known).
// The actions' functions are not state: notices.ts keeps them by id.
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Readable, Reduce } from '@askrubberduck/eddy'

export interface Notice {
  id: number
  text: string
  level: 'error' | 'info' | 'ok'
  ts: number
  count: number
  offline?: true // serve is down: the bar's banner says so, not a toast
  cause?: string // what keeps it true: `host:<name>`, `install:<key>`…; clear(cause) dismisses it
  act?: string // its action's label (Undo, Log, Open): its toast's button
  since?: number // its time runs from here: said, or let go
  held?: true
  gone?: true
}
type Say = { text: string; level: Notice['level']; at: number; cause?: string; act?: string; down?: boolean }
// last: the newest id given (ids only grow, a reset too); said: the id the last say landed on; serve: serve's
// standing notice's id while it is down or refused, dismissed or not; wasUp: serve has been up since connect.
type NoticesState = { list: Notice[]; last: number; said: number; serve: number; wasUp: boolean }
type NoticesActions = {
  say: Reduce<Say>
  gone: Reduce<{ id: number }>
  clear: Reduce<{ cause: string }>
  hold: Reduce<{ id: number; on: boolean; at: number }>
  serve: Reduce<{ serve?: number; wasUp?: boolean }>
  set: Reduce<Notice[]>
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    notices: DomainType<NoticesState, NoticesActions>
  }
}

const KEEP = 50
const life = (n: Notice) => (n.level !== 'error' ? 6000 : n.cause || n.offline || n.act ? undefined : 15_000)
// The last KEEP; the gone ones leave first, so a standing one outlives a run of short ones.
function trim(list: Notice[]) {
  let over = list.length - KEEP
  return over <= 0 ? list : list.filter((x) => !(x.gone && over-- > 0)).slice(-KEEP)
}
const edit = (list: Notice[], is: (n: Notice) => boolean, f: (n: Notice) => Notice) =>
  list.map((x) => (!x.gone && is(x) ? f(x) : x))
const goes = (n: Notice): Notice => ({ ...n, gone: true })

function say(s: Readable<'notices'>, { text, level, at, cause, act, down }: Say) {
  const live = s.list.filter((x) => !x.gone),
    last = live.at(-1)
  const standing = down && s.serve ? live.find((x) => x.id === s.serve) : undefined
  const caused = !standing && cause ? live.find((x) => x.cause === cause) : undefined
  const repeat = (x?: Notice) => x?.text === text && x.level === level
  const same = standing ?? (caused ? (repeat(caused) ? caused : undefined) : !act && repeat(last) ? last : undefined)
  const n: Notice = same
    ? { ...same, ts: at, since: at, count: same.count + 1, ...(act && { act }) }
    : {
        id: s.last + 1,
        text,
        level,
        ts: at,
        count: 1,
        ...(down && { offline: true as const }),
        ...(cause && { cause }),
        ...(act && { act }),
      }
  const list = caused && caused !== same ? edit(s.list, (x) => x === caused, goes) : s.list
  return {
    list: trim(same ? list.map((x) => (x === same ? n : x)) : [...list, n]),
    last: Math.max(s.last, n.id),
    said: n.id,
  }
}

// A live notice whose cause no longer holds, by the hosts domain.
function stale(n: Notice, hosts: Readable<'hosts'>) {
  const c = n.cause
  if (!c || n.gone) return false
  const of = (h: string) => (hosts.order.includes(h) ? hosts.by[h] : undefined)
  if (c.startsWith('host:')) return of(c.slice(5))?.up !== false
  if (!c.startsWith('ws:')) return false
  const at = c.indexOf('/'),
    h = of(c.slice(3, at))
  return !h || (h.up && !h.host?.workspaces.some((w) => w.id === c.slice(at + 1)))
}

export const notices = defineDomain('notices', ['hosts'], {
  state: { list: [], last: 0, said: 0, serve: 0, wasUp: false } as NoticesState,
  actions: {
    say: reduce((s, { input }) => say(s, input)),
    gone: reduce((s, { input: { id } }) => ({ list: edit(s.list, (x) => x.id === id, goes) })),
    clear: reduce((s, { input: { cause } }) => ({ list: edit(s.list, (x) => x.cause === cause, goes) })),
    hold: reduce((s, { input: { id, on, at } }) => ({
      list: edit(
        s.list,
        (x) => x.id === id,
        ({ held: _, ...n }) => (on ? { ...n, held: true } : { ...n, since: at }),
      ),
    })),
    serve: reduce((_, { input }) => input),
    set: reduce((s, { input }) => ({ list: input, serve: 0, last: Math.max(s.last, ...input.map((x) => x.id)) })),
  },
  watch: {
    // each live notice that goes by itself: a timer to its end, set again on any change of them
    expire: watch(
      (s) =>
        s.list
          .flatMap((n) => {
            const ms = !n.gone && !n.held ? life(n) : undefined
            return ms === undefined ? [] : [`${n.id}:${(n.since ?? n.ts) + ms}`]
          })
          .join(' '),
      (next, _prev, ctx) => {
        const timers = (next ? next.split(' ') : []).map((x) => {
          const [id = 0, end = 0] = x.split(':').map(Number)
          const timer = setTimeout(() => void ctx.emit('notices.gone', { id }).catch(() => {}), end - Date.now())
          ;(timer as { unref?: () => void }).unref?.()
          return timer
        })
        return () => timers.forEach(clearTimeout)
      },
    ),
    // a host back, or a workspace gone: their notices go
    hosts: watch(
      (s, read) => {
        const hosts = read('hosts')
        return s.list.flatMap((n) => (stale(n, hosts) ? [n.id] : [])).join(' ')
      },
      (next, _prev, ctx) => {
        for (const id of next ? next.split(' ').map(Number) : []) void ctx.emit('notices.gone', { id }).catch(() => {})
      },
    ),
  },
})
