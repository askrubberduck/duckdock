import type { AutoRow } from '../../client/automations.ts'
import { botLack, healthText, lackText } from '../../client/bots.ts'
import {
  asks,
  autosOf,
  blankHelper,
  chatEnd,
  chatsOf,
  helperEnd,
  mailNames,
  mailOf,
  type HelperForm,
  helperForm,
  helperFrom,
  helperLack,
  helperLine,
  type HelperRow,
  type Helpers,
  type Offer,
  offerForm,
  offerLine,
  offerTask,
  renewed,
  takeNew,
  helperTask,
  nameTaken,
  projectsOf,
  removeText,
  spent,
  spentText,
} from '../../client/helpers.ts'
import { lineDiff } from '../../client/kit-look.ts'
import type { Slot } from '../../client/models.ts'
import type { Notes } from '../../client/notes.ts'
import { type Key, key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { BOTS, type Helper, type HelperId, PERMISSIONS, type Project } from '../../protocol.ts'
import { C } from '../views.tsx'
import { addNote, noteList } from './notes.ts'
import { closeBoth, heading, type Item, note, type Pop, type Run, type SetPop } from './pop.ts'
import { line } from './usage.ts'

type HelperModel = {
  list: Helpers
  open?: HelperId // the one shown; none: the list
  row?: HelperRow // it, while it is there
  autos: readonly AutoRow[] | null
  notes: Notes // of the one shown
  slot: () => Slot // a new one's model
  wide: number // a wrapped text's width
}
type HelperActions = {
  start: (r: HelperRow, p: Project) => unknown // the new-chat form in its name
  put: (host: string, x: Helper) => Promise<unknown>
  remove: (host: string, id: HelperId) => Promise<unknown>
  openChat: (k: Key) => unknown
  clock: () => number
  run: Run
  setPop: SetPop
}

// /helpers: the list, enter opens one; then its facts, its instruction, its notes with keys of their own (noteList) and
// where it works. c: a chat in its name; n: a new one; e: change it; d: delete (y). Its projects and its model are the
// app's to pick: one made here works in every project.
export function helpersItems(m: HelperModel, a: HelperActions): Item[] {
  const { rows, offers, loading, off, hosts } = m.list,
    text = (s: string, fg?: string) =>
      Bun.wrapAnsi(s, m.wide, { hard: true, trim: false })
        .split('\n')
        .map((x) => line(x, fg))
  if (m.open) return m.row ? sheet(m.row, m, a, text) : [note(t(loading ? 'common.loading' : 'helper.none'))]
  const away = off.flatMap((host) => text(t('helper.away', { host }), C.dim)),
    make: Item['keys'] = hosts[0] ? { n: () => create(hosts[0]!, m, a) } : {}
  if (!(rows.length + offers.length))
    return [...(loading ? [note(t('common.loading'))] : text(t('tui.helper.none'))), ...away].map((x) => ({
      ...x,
      keys: make,
    }))
  return [
    ...rows.map((r): Item => {
      const end = [helperEnd(r), mailNames(r)].filter(Boolean).join(' · ')
      return {
        id: r.x.id,
        left: r.x.name,
        right: '',
        lines: [
          [[r.x.name, C.text], ...(end ? [[`  ${end}`, spent(r) ? C.warn : C.dim] as [string, string]] : [])],
          [[`  ${helperTask(r.x)}`, C.dim]],
        ],
        keys: { ...make, ...keysOf(r, m, a, false) },
        run: () =>
          a.setPop({ k: 'menu', kind: 'helpers', host: r.host, helper: r.x.id, title: r.x.name, q: '', idx: 0 }),
      }
    }),
    ...offers.map((o): Item => ({
      id: `${o.host}/${o.k.kit}/${o.k.file}`,
      left: o.k.name,
      right: '',
      lines: [
        [
          [o.k.name, C.text],
          [`  ${t('helper.off')}`, C.dim],
        ],
        [[`  ${offerTask(o)}`, C.dim]],
      ],
      keys: make,
      run: () => offered(o, m, a),
    })),
    ...away,
  ]
}
// A kit's helper that is off: its instruction, and the one act.
function offered(o: Offer, m: HelperModel, a: HelperActions) {
  const f = offerForm(o, m.slot())
  a.setPop((p) => ({
    ...{ k: 'choose', text: offerLine(o), card: o.k.name, at: a.clock() },
    ...{ note: t('tui.helper.new'), doc: o.k.prompt, up: p ?? undefined },
    ...numbered([
      {
        label: t('tui.helper.enable'),
        act: () => {
          const make = async (name: string) => {
            await a.put(o.host, whole(m, { ...f, name }))
            a.setPop({ k: 'menu', kind: 'helpers', host: o.host, helper: f.id, title: name.trim(), q: '', idx: 0 })
          }
          if (!nameTaken(m.list.rows, f)) return make(f.name)
          type(a, {
            ...{ text: `${t('helper.enable')} ${t('helper.f.name')}`, q: f.name, stay: true },
            ...{ note: t('helper.f.taken', { name: f.name }), to: make },
          })
        },
      },
    ]),
  }))
}

// What an act did to r, and u: r as it was.
const restore = (a: HelperActions, r: HelperRow, text: string, up: Pop | null | undefined) =>
  a.setPop({
    ...{ k: 'choose', text, at: a.clock(), up: up ?? undefined },
    ...{ hint: `u ${t('notes.restore')}`, opts: { u: () => a.put(r.host, r.x) } },
  })
const numbered = (xs: readonly { label: string; act: () => unknown }[]) => ({
  hint: xs.map((x, i) => `${i + 1} ${x.label}`).join(' · '),
  opts: Object.fromEntries(xs.map((x, i) => [String(i + 1), x.act])),
})
function keysOf(r: HelperRow, m: HelperModel, a: HelperActions, shown: boolean): Item['keys'] {
  const all = projectsOf(r),
    projects = all.slice(0, 9), // a key each
    up = m.list.hosts.includes(r.host),
    next = renewed(r)
  if (!up) return {}
  return {
    ...(projects.length
      && !spent(r) && {
        c: () =>
          projects.length === 1
            ? a.start(r, projects[0]!)
            : a.setPop((p) => ({
                k: 'choose',
                text: t('newChat.where'),
                at: a.clock(),
                ...(all.length > projects.length && { note: t('tui.helper.more') }),
                ...numbered(projects.map((x) => ({ label: x.name, act: () => a.start(r, x) }))),
                up: p ?? undefined,
              })),
      }),
    ...(shown && { e: () => change(r, m, a) }),
    ...(shown
      && next && {
        k: () =>
          a.setPop((p) => ({
            ...{ k: 'choose', text: t('helper.newText'), card: r.x.name, note: '', at: a.clock() },
            // the doc is markdown: as plain lines, a + is a list's mark
            doc: ['````diff', ...lineDiff(r.x.prompt, next.prompt).map((y) => `${y.op} ${y.line}`), '````'].join('\n'),
            ...numbered([
              {
                label: t('helper.take'),
                act: () =>
                  a.put(r.host, takeNew(r.x, next)).then(() => restore(a, r, t('helper.taken', { name: r.x.name }), p)),
              },
            ]),
            up: p ?? undefined,
          })),
      }),
    d: () =>
      a.setPop((p) => ({
        k: 'choose',
        text: removeText(r, m.autos),
        at: a.clock(),
        opts: {
          y: () =>
            a
              .remove(r.host, r.x.id)
              .then(() => restore(a, r, t('helper.removed', { name: r.x.name }), shown ? p?.up : p)),
        },
        up: p ?? undefined,
      })),
  }
}

// A field of the form, typed in a popup: what the form makes of it is saved at once.
function type(
  a: HelperActions,
  o: { text: string; q: string; note?: string; to: (v: string) => Promise<unknown>; stay?: true },
) {
  a.setPop((p) => ({
    ...{ k: 'rename', text: o.text, q: o.q, up: p ?? undefined },
    ...(o.note && { note: o.note }),
    save: async (v) => {
      await o.to(v)
      if (!o.stay) a.setPop(closeBoth)
    },
  }))
}
const whole = (m: HelperModel, f: HelperForm): Helper => {
  if (nameTaken(m.list.rows, f)) throw new Error(t('helper.f.taken', { name: f.name.trim() }))
  const x = helperFrom(f)
  if (!x) throw new Error(helperLack(f))
  return x
}
// Its name, then what it does.
function create(host: string, m: HelperModel, a: HelperActions) {
  const f = blankHelper(host, m.slot())
  type(a, {
    ...{ text: `${t('helper.new')}: ${t('helper.f.name')}`, q: '', stay: true },
    to: async (name) => {
      if (!name.trim()) throw new Error(t('auto.f.lacks', { what: t('helper.f.name') }))
      if (nameTaken(m.list.rows, { ...f, name })) throw new Error(t('helper.f.taken', { name: name.trim() }))
      a.setPop({
        ...{ k: 'rename', text: `${name.trim()}: ${t('helper.what')}`, q: '', note: t('tui.helper.new') },
        save: (prompt) =>
          a
            .put(host, whole(m, { ...f, name, prompt }))
            .then(() =>
              a.setPop({ k: 'menu', kind: 'helpers', host, helper: f.id, title: name.trim(), q: '', idx: 0 }),
            ),
      })
    },
  })
}
function change({ host, x }: HelperRow, m: HelperModel, a: HelperActions) {
  const f = helperForm({ host, x, today: 0, mail: [] }),
    lines = x.prompt.includes('\n'), // this field has one line: it would lose the others
    put = (y: Partial<HelperForm>) => a.put(host, whole(m, { ...f, ...y }))
  const field = (k: 'name' | 'prompt' | 'max', label: string, hint?: string) => {
    const q = f[k].replace(/\s+/g, ' ') // one line: saved as it is, it would lose the instruction's lines
    return {
      label,
      act: () => type(a, { text: label, q, note: hint, to: async (v) => void (v !== q && (await put({ [k]: v }))) }),
    }
  }
  a.setPop((p) => ({
    k: 'choose',
    text: `${t('helper.edit')}. ${t(lines ? 'tui.helper.appLines' : 'tui.helper.app')}`,
    at: a.clock(),
    ...numbered([
      field('name', t('helper.f.name')),
      ...(lines ? [] : [field('prompt', t('helper.what'))]),
      field('max', t('helper.f.max'), t('helper.f.maxNote')),
      {
        label: t('common.permission'),
        act: () =>
          a.setPop({
            ...{ k: 'choose', text: t(`helper.perm.${x.permission}`), at: a.clock(), up: p ?? undefined },
            ...numbered(PERMISSIONS.map((k) => ({ label: t(`perm.${k}`), act: () => put({ permission: k }) }))),
          }),
      },
    ]),
    up: p ?? undefined,
  }))
}

function sheet(r: HelperRow, m: HelperModel, a: HelperActions, text: (s: string, fg?: string) => Item[]): Item[] {
  const { host, x } = r,
    chats = chatsOf(r),
    own = autosOf(m.autos, x.id)
  const out: Item[] = [
    ...text(helperLine(r), C.dim),
    ...(x.projects?.length === 0 ? text(t('helper.nowhere'), C.warn) : spent(r) ? text(spentText(r), C.warn) : []),
    ...(renewed(r) ? text(`${t('helper.kitChanged')} ${t('helper.kitFormer')} ${t('tui.helper.kitKey')}`, C.warn) : []),
    heading(t('helper.what')),
    ...text(x.prompt),
    ...(asks(x).length
      ? [heading(t('helper.f.asks')), ...text(asks(x).join(', ')), ...text(t('helper.asksNote'), C.dim)]
      : []),
    ...noteList({ title: t('notes.title'), host, notes: m.notes, none: t('helper.noteNone') }, a, text),
    heading(t('helper.works')),
    ...chats.map((s): Item => ({
      left: s.title || s.id,
      right: chatEnd(r, s),
      keep: true,
      run: () => a.openChat(key(host, s.id)),
    })),
    ...own.map(({ a: y }): Item => ({ left: y.name, right: t('helper.auto') })),
    ...(chats.length + own.length ? [] : text(t('helper.worksNone'), C.dim)),
    ...(mailOf(r).length ? [heading(t('bots.title'))] : []),
    ...mailOf(r).flatMap((b) => {
      const lack = botLack(b)
      return text(`${BOTS[b.kind].name}: ${lack ? lackText(lack, b.kind) : healthText(b)}`, lack ? C.warn : undefined)
    }),
    ...text(t('tui.helper.foot'), C.dim),
  ]
  const keys = { ...keysOf(r, m, a, true), ...(m.notes.v && { a: () => addNote(m.notes, a) }) }
  return out.map((y) => (y.head ? y : { ...y, keys: { ...keys, ...y.keys } }))
}
