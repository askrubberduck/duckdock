import { botLack, healthText, lackText, unsentText } from '../../client/bots/bots.ts'
import {
  advises,
  askLines,
  asksLines,
  askTitle,
  botDot,
  botEnd,
  botStatus,
  canAdvise,
  deedText,
  doesLines,
  doneToday,
  firstCard,
  type HelperForm,
  helperForm,
  helperFrom,
  type HelperRow,
  type Helpers,
  helperTask,
  listed,
  mailName,
  mailOf,
  lookText,
  mayLines,
  permissionOf,
  nameTaken,
  type Offer,
  offerNote,
  renewed,
  rhythms,
  rhythmText,
  setAdvice,
  takeNew,
  works,
} from '../../client/bots/helpers.ts'
import { type ForemanRow, foremenNeeds } from '../../client/factory/foremen.ts'
import { lineDiff } from '../../client/kits/look.ts'
import type { Notes } from '../../client/notes.ts'
import { fmtTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import {
  hasJob,
  type Helper,
  type HelperAsk,
  type HelperDeed,
  type HelperId,
  PERMISSIONS,
  type SessionId,
  type Wake,
} from '../../protocol.ts'
import { C } from '../views.tsx'
import { addNote, noteList, numbered } from './notes.ts'
import { closeBoth, heading, type Item, note, type Pop, type Run, type SetPop } from './pop.ts'
import { wrapped } from './usage.ts'

type HelperModel = {
  list: Helpers
  foremen: readonly ForemanRow[] // those to show
  open?: HelperId // the one that the sheet is about; none: the list
  row?: HelperRow // it, while it is there
  notes: Notes // of that one
  deeds: readonly HelperDeed[] // its
  wide: number // a wrapped text's width
}
type HelperActions = {
  talk: (host: string, id: HelperId) => Promise<unknown> // opens its conversation
  make: (host: string, o?: Offer) => Promise<unknown> // a new one, its conversation open
  put: (host: string, x: Helper, wakes?: readonly Wake[]) => Promise<unknown>
  remove: (host: string, id: HelperId) => Promise<unknown>
  decide: (r: HelperRow, yes: boolean) => Promise<unknown> // the change that the bot asks for
  anew: (host: string, id: HelperId) => Promise<unknown>
  set: (host: string, id: HelperId, x: { off?: boolean; every?: number }) => Promise<unknown>
  stop: (host: string, ids: SessionId[]) => Promise<unknown>
  clock: () => number
  run: Run
  setPop: SetPop
}

// /bots: the list, the foreman first, enter opens a bot's conversation; o: about it, as ^o there; n: a new one, which the human makes by
// words.
export function helpersItems(m: HelperModel, a: HelperActions): Item[] {
  const { rows, offers, hosts } = m.list,
    text = wrapped(m.wide)
  if (m.open) return m.row ? sheet(m.row, m, a, text) : [note(t('helper.gone'))]
  const keys: Item['keys'] = hosts.length ? { n: () => create(hosts, a) } : {}
  const boss = (): Item => {
    const n = foremenNeeds(m.foremen),
      needs = n ? t('helper.waits', { n }) : ''
    return {
      id: 'foreman',
      left: t('foreman.name'),
      right: '',
      lines: [
        [[t('foreman.name'), C.text], ...(needs ? [[`  ${needs}`, C.warn] as [string, string]] : [])],
        [[`  ${t('foreman.what')}`, C.dim]],
      ],
      keys,
      run: () => a.setPop(foremanPop()),
    }
  }
  const bosses = m.foremen.length ? [boss()] : []
  const bots = listed(rows).map((r): Item => {
    const end = r.state ? botStatus(r) || botEnd(r) : ''
    return {
      id: r.x.id,
      left: r.x.name,
      right: '',
      lines: [
        [[r.x.name, C.text], ...(end ? [[`  ${end}`, botDot(r) === 'warn' ? C.warn : C.dim] as [string, string]] : [])],
        [[`  ${r.state ? helperTask(r.x) || t('helper.greet') : t('helper.old', { host: r.host })}`, C.dim]],
      ],
      keys: { ...keys, ...(r.state && { o: () => a.setPop(about(r.host, r.x)) }) },
      run: () => r.state && a.run(a.talk(r.host, r.x.id)),
    }
  })
  const kits = offers.map((o): Item => ({
    id: `${o.host}/${o.k.kit}/${o.k.file}`,
    left: o.k.name,
    right: offerNote(o),
    keys,
    run: () => a.run(a.make(o.host, o)),
  }))
  if (!(bosses.length + bots.length + kits.length))
    return text(t(hosts.length ? 'tui.helper.none' : 'tui.helper.noneYet'), C.dim).map((x) => ({ ...x, keys }))
  return [...bosses, ...bots, ...kits]
}
const foremanPop = (): Pop => ({
  ...{ k: 'menu', kind: 'factory', q: '', idx: 0 },
  ...{ boss: true, title: t('foreman.name') },
})
const ASK_ROW = 'ask' // the yes to the change that the bot asks for: About opens on it
export const about = (host: string, { id, name }: Pick<Helper, 'id' | 'name'>): Pop => ({
  ...{ k: 'menu', kind: 'helpers', q: '', idx: 0 },
  ...{ host, helper: id, title: name, sel: ASK_ROW },
})
function create(hosts: readonly string[], a: HelperActions) {
  if (!hosts[1]) return a.run(a.make(hosts[0]!))
  a.setPop((p) => ({
    ...{ k: 'choose', text: `${t('helper.new')}: ${t('common.host')}`, at: a.clock(), up: p ?? undefined },
    ...numbered(hosts.slice(0, 9).map((h) => ({ label: h, act: () => a.make(h) }))),
  }))
}

// What an act did to r, and u: r as it was.
const restore = (a: HelperActions, r: HelperRow, text: string, up: Pop | null | undefined) =>
  a.setPop({
    ...{ k: 'choose', text, at: a.clock(), up: up ?? undefined },
    ...{ hint: `u ${t('notes.restore')}`, opts: { u: () => a.put(r.host, r.x, r.state?.wakes) } },
  })
const compare = (r: HelperRow, a: HelperActions, next: NonNullable<ReturnType<typeof renewed>>) =>
  a.setPop((p) => ({
    ...{ k: 'choose', text: t('helper.newText'), card: r.x.name, note: '', at: a.clock(), up: p ?? undefined },
    // the doc is markdown: as plain lines, a + is a list's mark
    doc: ['````diff', ...lineDiff(r.x.prompt, next.prompt).map((y) => `${y.op} ${y.line}`), '````'].join('\n'),
    ...numbered([
      {
        label: t('helper.take'),
        act: () =>
          a.put(r.host, takeNew(r.x, next)).then(() => restore(a, r, t('helper.taken', { name: r.x.name }), p)),
      },
    ]),
  }))
const sure = (a: HelperActions, text: string, y: (up: Pop | null) => Promise<unknown>) =>
  a.setPop((p) => ({ k: 'choose', text, at: a.clock(), opts: { y: () => y(p) }, up: p ?? undefined }))

// A field of the form, typed in a popup: what the form makes of it is saved at once.
function type(a: HelperActions, o: { text: string; q: string; note?: string; to: (v: string) => Promise<unknown> }) {
  a.setPop((p) => ({
    ...{ k: 'rename', text: o.text, q: o.q, up: p ?? undefined },
    ...(o.note && { note: o.note }),
    save: async (v) => {
      await o.to(v)
      a.setPop(closeBoth)
    },
  }))
}
function change({ host, x }: HelperRow, m: HelperModel, a: HelperActions) {
  const f = helperForm(host, x),
    lines = x.prompt.includes('\n') // this field has one line: it would lose the others
  const put = async (y: Partial<HelperForm>) => {
    const g = { ...f, ...y },
      next = helperFrom(g)
    if (nameTaken(m.list.rows, g)) throw new Error(t('helper.f.taken', { name: g.name.trim() }))
    if (!next) throw new Error(t(y.max === undefined ? 'tui.helper.empty' : 'helper.f.maxBad'))
    await a.put(host, next)
  }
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
            ...{ k: 'choose', text: t(`helper.perm.${permissionOf(host, x)}`), at: a.clock(), up: p ?? undefined },
            ...numbered(PERMISSIONS.map((k) => ({ label: t(`perm.${k}`), act: () => put({ permission: k }) }))),
          }),
      },
    ]),
    up: p ?? undefined,
  }))
}

const DEEDS = 5 // of the journal's, the last ones
const askRows = (r: HelperRow, ask: HelperAsk) => {
  if (ask.needs) return [ask.needs.why, t('helper.needWhere')]
  if (ask.merged) return [t('helper.mergeWhy', { n: ask.merged })]
  if (!ask.first) return askLines(r, ask).map(([name, value]) => `${name}: ${value}`)
  const { job, does, asks, foot } = firstCard(r, ask)
  return [job, ...does.map((l) => `✓ ${l}`), `? ${asks}`, foot]
}
// About a bot: the change that it asks for, its instruction, when it starts by itself, its notes with keys of their own
// (noteList), what it may do and the messenger; then its acts.
function sheet(r: HelperRow, m: HelperModel, a: HelperActions, text: (s: string, fg?: string) => Item[]): Item[] {
  const { host, x, state, up, talk } = r,
    ask = state?.ask,
    next = renewed(r),
    mail = mailOf(r),
    lack = mail && botLack(mail),
    busy = [talk, ...r.tasks].flatMap((s) => (s && works(s) ? [s.id] : []))
  const fact = ([name, value]: [string, string]) => text(`${name}: ${value}`)
  const act = (left: string, run: () => unknown, id?: string): Item => ({ left, right: '', keep: true, run, id })
  const out: Item[] = [
    ...(ask
      ? [
          heading(askTitle(ask)),
          ...askRows(r, ask).flatMap((l) => text(l)),
          ...(!up
            ? []
            : ask.first
              ? [act(t('helper.begin'), () => a.run(a.decide(r, true)), ASK_ROW)]
              : [
                  act(
                    t(ask.needs ? 'helper.connected' : ask.merged ? 'helper.mergeYes' : 'helper.allow'),
                    () => a.run(a.decide(r, true)),
                    ASK_ROW,
                  ),
                  act(t(ask.needs ? 'helper.without' : ask.merged ? 'helper.mergeNo' : 'helper.refuse'), () =>
                    a.run(a.decide(r, false)),
                  ),
                ]),
        ]
      : []),
    heading(t('helper.what')),
    ...text(helperTask(x) ? x.prompt : t('helper.greet')),
    ...(next
      ? [
          ...text(`${t('helper.kitChanged')} ${t('helper.kitFormer')}`, C.warn),
          ...(up ? [act(t('helper.compare'), () => compare(r, a, next))] : []),
        ]
      : []),
    ...(state && hasJob(x)
      ? [
          heading(t('helper.doesAlone')),
          ...doesLines(host, state, 'does').flatMap((l) => text(l)),
          heading(t('helper.asksYou')),
          ...asksLines(state).flatMap((l) => text(l)),
        ]
      : []),
    ...(m.deeds.length
      ? [
          heading(`${t('helper.journal')} · ${t('helper.todayTitle')}: ${doneToday(m.deeds).length}`),
          ...m.deeds.slice(0, DEEDS).flatMap((d) => text(`${fmtTime(d.ts)}  ${deedText(d)}`)),
        ]
      : []),
    ...noteList({ title: t('helper.remembers'), host, notes: m.notes, none: t('helper.noteNone') }, a, text),
    ...(state && hasJob(x)
      ? [
          heading(t('helper.alone')),
          ...(up
            ? [
                act(`${state.off ? '☐' : '☑'} ${lookText(r)}`, () => a.run(a.set(host, x.id, { off: !state.off }))),
                ...(state.off
                  ? []
                  : [
                      act(`${t('helper.looks')}: ${rhythmText(state.every)}`, () =>
                        a.setPop((p) => ({
                          ...{ k: 'choose', text: t('helper.looks'), at: a.clock(), up: p ?? undefined },
                          ...numbered(
                            rhythms(state.every).map((every) => ({
                              label: rhythmText(every),
                              act: () => a.set(host, x.id, { every }),
                            })),
                          ),
                        })),
                      ),
                    ]),
              ]
            : []),
        ]
      : []),
    heading(t('helper.may')),
    ...mayLines(host, x, r).flatMap(fact),
    ...(mail
      ? [
          heading(t('helper.mail')),
          ...text(
            `${mailName(mail)}: ${lack ? lackText(lack, mail.kind) : healthText(mail)}`,
            lack ? C.warn : undefined,
          ),
          ...(unsentText(mail) ? text(unsentText(mail), C.warn) : []),
        ]
      : []),
    ...(up
      ? [
          note(''),
          ...(canAdvise(x)
            ? [
                act(`${advises(x) ? '☑' : '☐'} ${t('helper.advise')}`, () =>
                  a.run(a.put(host, setAdvice(x, !advises(x)))),
                ),
              ]
            : []),
          ...(busy.length ? [act(t('helper.stop'), () => a.run(a.stop(host, busy)))] : []),
          ...(talk?.lastSeq
            ? [act(t('helper.anew'), () => sure(a, t('helper.anewAsk'), () => a.anew(host, x.id)))]
            : []),
        ]
      : []),
  ]
  const keys: Item['keys'] = up
    ? {
        ...(hasJob(x) && { e: () => change(r, m, a) }),
        ...(m.notes.v && { a: () => addNote(m.notes, a) }),
        d: () =>
          sure(a, t('helper.removeAsk', { name: x.name }), (p) =>
            a.remove(host, x.id).then(() => restore(a, r, t('helper.removed', { name: x.name }), p?.up)),
          ),
      }
    : {}
  return out.map((y) => (y.head ? y : { ...y, keys: { ...keys, ...y.keys } }))
}
