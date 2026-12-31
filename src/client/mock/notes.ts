// The mock's memory of automations and foremen on each host, by hostd's rules (hostd/notes/notes.ts).
import { fitNote, HostError, type Note, noteHolds, noteKindsOf, type NoteOwner } from '../../protocol.ts'
import type { Handlers } from './index.ts'

type NoteHandlers = Pick<Handlers, `notes.${string}` & keyof Handlers>
export function createNotes(seed: Record<string, Note[]> = {}): NoteHandlers {
  const kept = new Map(Object.entries(seed))
  let ids = Math.max(0, ...[...kept.values()].flat().map((x) => x.id))
  const of = (host: string, w: NoteOwner) => {
    const k = `${host}/${w.kind}/${w.id}`
    if (!kept.has(k)) kept.set(k, [])
    return kept.get(k)!
  }
  const live = (all: Note[]) => all.filter((x) => noteHolds(x, Date.now()))
  const find = (xs: Note[], id: number) => {
    const x = xs.find((y) => y.id === id)
    if (!x) throw new HostError('absent', `no note ${id} here`)
    return x
  }
  const noAgents = () => {
    throw new Error('no agents in mock mode')
  }
  return {
    'notes.agent_save': noAgents,
    'notes.agent_forget': noAgents,
    'notes.agent_find': noAgents,
    'notes.list': (host, p) => ({ notes: of(host, p.owner).toReversed() }),
    'notes.put': (host, { owner, note: d }) => {
      const all = of(host, owner),
        { was: old, ...draft } = d,
        was = old === undefined ? undefined : find(live(all), old),
        id = ++ids,
        note: Note = { ...draft, text: d.text.trim(), id, line: was?.line ?? id, by: 'human', at: Date.now() }
      if (!noteKindsOf(owner).includes(d.kind)) throw new HostError('refused', `a ${d.kind} is a helper's own`)
      if (d.until !== undefined && d.until <= Date.now()) throw new HostError('refused', 'the note ends in the past')
      const same = live(all).find(
        (x) =>
          !was
          && x.kind === 'order'
          && d.kind === 'order'
          && x.text === note.text
          && x.until === d.until
          && x.project === d.project,
      )
      if (same) return { note: same }
      fitNote(
        live(all).filter((x) => x !== was),
        note.text,
      )
      if (was) was.gone = Date.now()
      all.push(note)
      return { note }
    },
    'notes.forget': (host, p) => {
      find(live(of(host, p.owner)), p.id).gone = Date.now()
      return {}
    },
    'notes.restore': (host, p) => {
      const all = of(host, p.owner),
        x = find(
          all.filter((y) => y.gone),
          p.id,
        ),
        instead = live(all).find((y) => y.line === x.line)
      fitNote(
        live(all).filter((y) => y !== instead),
        x.text,
      )
      if (instead) instead.gone = Date.now()
      delete x.gone
      return {}
    },
  }
}
