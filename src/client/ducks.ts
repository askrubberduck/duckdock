// A chat's duck as both frontends draw it (zod- and node-free): its breed's name in the app's language and its 8×8
// picture, one shape for all, coloured by breed (head, body, wing, beak). The frame's colour is the agent's: theirs.
import { locale, t } from '../i18n/index.ts'
import { breedOf, DUCKS, EPITHETS } from '../lib/ducks.ts'
import type { Session } from '../protocol.ts'
import type { Client } from './types.ts'

type Breed = (typeof DUCKS)[number]
// H head, B body, W wing, K beak, E eye.
export const DUCK_GRID = [
  '........',
  '..HH....',
  '.HEH....',
  'KHHH....',
  '..HBBBB.',
  '.BBBBBBB',
  '.BBWWWB.',
  '..BBBB..',
]
export const DUCK_PALETTE: Record<Breed, readonly [string, string, string, string]> = {
  mallard: ['#2f8f4e', '#b9a58a', '#5b6fd6', '#e6c34a'],
  teal: ['#a0522d', '#9a9a9a', '#2fa36b', '#333333'],
  eider: ['#f2f2f2', '#2a2a2a', '#f2f2f2', '#c9b48a'],
  pintail: ['#7a5a3a', '#e8e4dc', '#8a8a8a', '#6b7a8c'],
  wigeon: ['#b5552e', '#c9a9a0', '#f0f0f0', '#7d8fa3'],
  gadwall: ['#8a7d6e', '#9c9488', '#3a3a3a', '#4a4a4a'],
  scaup: ['#2a3a2e', '#d8d8d8', '#f0f0f0', '#7aa0c8'],
  merganser: ['#1f5b3a', '#f0ebe3', '#2a2a2a', '#c43a2a'],
  bufflehead: ['#3a2a5a', '#f2f2f2', '#2a2a2a', '#7a7a8a'],
  canvasback: ['#8a3a1e', '#e8e4dc', '#2a2a2a', '#2a2a2a'],
  shoveler: ['#1f6b4a', '#f0f0f0', '#b5552e', '#2a2a2a'],
  garganey: ['#7a4a3a', '#b8b0a8', '#8aa8c8', '#2a2a2a'],
  smew: ['#ffffff', '#f0f0f0', '#2a2a2a', '#555555'],
  goldeneye: ['#1d5c3c', '#f0f0f0', '#2a2a2a', '#2a2a2a'],
  harlequin: ['#3a4a6a', '#4a5a7a', '#f0f0f0', '#a35a3a'],
  redhead: ['#b5402a', '#8a8a8a', '#3a3a3a', '#7aa0c8'],
  ruddy: ['#3a2a2a', '#a8502a', '#a8502a', '#5a8ad8'],
  muscovy: ['#e8e8e8', '#2a2a2a', '#3a6a5a', '#d84a4a'],
  pekin: ['#f5f0e0', '#f5f0e0', '#ece4cc', '#f0a030'],
  mandarin: ['#e8873a', '#c46a3a', '#6a4ab8', '#dd3333'],
  'wood-duck': ['#2a6a4a', '#8a5a3a', '#3a4a8a', '#d84a3a'],
  'black-duck': ['#5a4a3a', '#3a3028', '#5a4ab8', '#c8b84a'],
  mottled: ['#a08a6a', '#6a5440', '#3a8a6a', '#e0c040'],
  baikal: ['#2a6a5a', '#b8a088', '#8a7a6a', '#2a2a2a'],
  falcated: ['#5a3a6a', '#a8a8a0', '#2a6a5a', '#2a2a2a'],
  steamer: ['#8a8a8a', '#6a6a6a', '#f0f0f0', '#e0a030'],
  scoter: ['#1a1a1a', '#1a1a1a', '#f0f0f0', '#e08030'],
  longtail: ['#f0ece4', '#3a3028', '#8a7a6a', '#d88aa0'],
  ringneck: ['#3a2a4a', '#9a9a9a', '#2a2a2a', '#c8c8c8'],
  whistler: ['#8a6a4a', '#b5552e', '#2a2a2a', '#d84a6a'],
  shelduck: ['#1f4a3a', '#f0f0f0', '#b5552e', '#c43a3a'],
  torrent: ['#f0f0f0', '#5a4a3a', '#6a6a6a', '#d84a3a'],
  comb: ['#e8e8e8', '#e8e8e8', '#2a3a5a', '#2a2a2a'],
  musk: ['#4a4038', '#5a5048', '#3a3028', '#2a2a2a'],
  spotbill: ['#8a7a68', '#6a5a48', '#3a5aa8', '#e0c040'],
  hottentot: ['#2a2a2a', '#c8b890', '#3a7a5a', '#7aa0c8'],
  marbled: ['#b8a890', '#c8b8a0', '#a89880', '#3a3a3a'],
  pochard: ['#a83a2a', '#a8a8a8', '#2a2a2a', '#3a3a3a'],
  'blue-wing': ['#4a5a7a', '#a8846a', '#7aa0d8', '#2a2a2a'],
  cinnamon: ['#b5522b', '#b5522b', '#7fb3d6', '#333333'],
}
// The breed of a handle (sly-teal is a teal), if it is a duck's.
export const duckOf = (handle: string | undefined): Breed | undefined =>
  handle ? (breedOf(handle) as Breed | undefined) : undefined
const PLACE_NAMES: ReadonlySet<Breed> = new Set(['pekin', 'muscovy', 'baikal', 'hottentot'])
// A chat's name for the human: its breed's in the app's language, its epithet before it agreeing with the breed's
// gender (sly-teal: "Sly teal", «Хитрый чирок»), a number after it (teal-2: "Teal 2"); else its own handle.
export const duckLabel = (handle: string) => {
  const b = duckOf(handle)
  if (!b) return handle
  const m = new RegExp(`^(?:([a-z]+)-)?${b}(?:-(\\d+))?$`).exec(handle),
    e = EPITHETS.find((x) => x === m?.[1])
  if (!m || (m[1] && !e)) return handle // a prefix of the human's own: the handle as they wrote it
  const name = t(`duck.${b}`),
    n = m[2] ? ` ${m[2]}` : ''
  if (!e) return name + n
  const ep = t(`${t(`duckG.${b}`) === 'f' ? 'epithetF' : 'epithet'}.${e}`)
  // after the epithet the breed goes on in lower case ("Sly teal", «Хитрый чирок»), but an English name from a place
  // keeps its capital ("Sly Pekin")
  const lower = locale() === 'ru' || !PLACE_NAMES.has(b)
  return `${ep} ${lower ? name.charAt(0).toLowerCase() + name.slice(1) : name}${n}`
}

// A chat's rename as one line, both frontends': its title, then its @handle; an @word at the end asks for that handle
// (hostd keeps the old one as an alias, and refuses a malformed or held one, saying why). null: nothing changed.
const TAIL = /(?:^|\s)@(\S+)$/
export const renameValue = (s: Pick<Session, 'title' | 'handle'>) => (s.handle ? `${s.title} @${s.handle}` : s.title)
export function renameParams(s: Pick<Session, 'id' | 'title' | 'handle'>, text: string) {
  const v = text.trim(),
    m = TAIL.exec(v)
  const title = (m ? v.slice(0, m.index) : v).trim(),
    handle = m?.[1]
  if ((!title || title === s.title) && (!handle || handle === s.handle)) return null
  return {
    session: s.id,
    ...(title && title !== s.title && { title }),
    ...(handle && handle !== s.handle && { handle }),
  }
}
// The rename sent, or nothing when nothing changed: the app's inline field and the TUI's popup.
export const renameChat = (
  call: Client['call'],
  host: string,
  s: Pick<Session, 'id' | 'title' | 'handle'>,
  v: string,
) => ((p) => (p ? call(host, 'session.rename', p) : Promise.resolve(null)))(renameParams(s, v))
