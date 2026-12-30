// Duck names (zod- and node-free: hostd, the mock and the clients read them): a worktree's default name, and a chat's
// handle, its name on the board.
import { HostError, type Session, type Workspace } from '../protocol.ts'
import { Duration } from './time.ts'

// Default worktree names (hostd/sessions/workspaces.ts duckName): an epithet and a duck, brave-mallard.
export const EPITHETS = [
  'brave',
  'calm',
  'bold',
  'swift',
  'quiet',
  'merry',
  'lucky',
  'sunny',
  'plucky',
  'nimble',
  'jolly',
  'keen',
  'proud',
  'witty',
  'cozy',
  'dapper',
  'fuzzy',
  'gentle',
  'happy',
  'humble',
  'jaunty',
  'kind',
  'lively',
  'mellow',
  'noble',
  'peppy',
  'perky',
  'quick',
  'sleek',
  'snappy',
  'spry',
  'steady',
  'sturdy',
  'tidy',
  'zesty',
  'breezy',
  'chipper',
  'daring',
  'eager',
  'sly',
] as const
export const DUCKS = [
  'mallard',
  'teal',
  'eider',
  'pintail',
  'wigeon',
  'gadwall',
  'scaup',
  'merganser',
  'bufflehead',
  'canvasback',
  'shoveler',
  'garganey',
  'smew',
  'goldeneye',
  'harlequin',
  'redhead',
  'ruddy',
  'muscovy',
  'pekin',
  'mandarin',
  'wood-duck',
  'black-duck',
  'mottled',
  'baikal',
  'falcated',
  'steamer',
  'scoter',
  'longtail',
  'ringneck',
  'whistler',
  'shelduck',
  'torrent',
  'comb',
  'musk',
  'spotbill',
  'hottentot',
  'marbled',
  'pochard',
  'blue-wing',
  'cinnamon',
] as const
export const DUCK_NAMES = EPITHETS.flatMap((e) => DUCKS.map((d) => `${e}-${d}`))

const DUCKY = new RegExp(`^((${EPITHETS.join('|')})-)?(${DUCKS.join('|')})(-\\d+)?$`) // a bare duck, or with an epithet
// Named by hostd (a duck, or the id before ducks), not by the user: its first titled chat labels it.
export const defaultNamed = (w: Pick<Workspace, 'id' | 'name'>) => w.name === w.id || DUCKY.test(w.name)
// The breed a duck name carries: chipper-cinnamon and cinnamon-2 are cinnamon's; none for any other name.
export const breedOf = (name: string) => DUCKS.find((d) => new RegExp(`(^|-)${d}(-\\d+)?$`).test(name))
// A handle stays its chat's while the chat lives and a week after its archive: old posts never mix two ducks up.
export const HANDLE_HELD_MS = Duration.Week
// The handles a project's chats hold now: every name and former name of a chat not archived, or archived lately.
export function heldHandles(
  chats: readonly (Pick<Session, 'handle' | 'aliases' | 'archivedAt'> & { workspace: { archivedAt?: number } })[],
  now: number,
) {
  const out = new Set<string>()
  for (const s of chats) {
    const gone = s.archivedAt ?? s.workspace.archivedAt
    if (gone !== undefined && now - gone >= HANDLE_HELD_MS) continue
    for (const h of [s.handle, ...(s.aliases ?? [])]) if (h) out.add(h)
  }
  return out
}
// A new chat's handle: its workspace's breed (the chat and its branch match), else the first free breed; a breed held
// takes an epithet (sly-teal); past them all, a number.
export function handleFor(workspace: string, held: ReadonlySet<string>) {
  const want = breedOf(workspace)
  const order = want ? [want, ...EPITHETS.map((e) => `${e}-${want}`)] : [...DUCKS, ...DUCK_NAMES]
  for (let n = 1; ; n++)
    for (const x of order) {
      const h = n === 1 ? x : `${x}-${n}`
      if (!held.has(h)) return h
    }
}
// A handle the human or an agent gives: lower case letters, digits and -, a letter first.
export const HANDLE = /^[a-z][a-z0-9-]{1,39}$/
// A chat's handle by a rename: refused when its project holds it (held: its other chats' handles and ids, and the
// names of late posts) or it is @human; the old one kept as an alias, still tagged.
export function renamed(s: Pick<Session, 'handle' | 'aliases'>, held: ReadonlySet<string>, want: string) {
  if (want === 'human' || held.has(want)) throw new HostError('refused', `@${want} is taken in this project`)
  const aliases = [...new Set([...(s.aliases ?? []), ...(s.handle ? [s.handle] : [])])].filter((a) => a !== want)
  return { handle: want, aliases }
}
