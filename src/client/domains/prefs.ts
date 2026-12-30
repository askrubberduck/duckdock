// The prefs domain (eddy): the loadout, the language, links, labs and dock.json's switches, one view for the app and
// the TUI. The app sets it from serve's loadout message (app/agents/models.tsx syncLoadout); the TUI from the files
// (client/prefs.ts prefsNow), again on each change of prefs.json or dock.json.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { Lab } from '../../lib/labs.ts'
import type { Slot } from '../../schema/client.ts'
import type { BrowserProfile, Notify, OpenLinks, PrefLang, StatusField } from '../prefs.ts'
import type { ClientUpdate, SelfUpdate } from '../types.ts'

export type Prefs = {
  loadout?: Slot[] // undefined: never set (the TUI seeds it)
  lang: PrefLang
  openLinks: OpenLinks
  openGitLinks: OpenLinks
  hostBrowser?: string
  browserProfile: BrowserProfile
  labs: Lab[]
  off: string[] // the hosts turned off (Settings › Hosts lists them)
  groupSteps: boolean
  steer: boolean
  dockCopy?: boolean // a moved panel's copy of dock.json: the shared settings are read-only
  browsers: { id: string; name: string }[]
  version?: string
  prefsFile?: string
  term?: boolean // this paired device may open terminals
  screen?: boolean // and workspaces' screens
  update?: SelfUpdate | null // a newer duckdock, serve's check
  notify?: Notify // the TUI's alone
  statusLine?: StatusField[] // the TUI's alone
}
type PrefsActions = { put: Reduce<Prefs>; set: Reduce<Partial<Prefs>> } // put: whole, set: some fields

declare module '@askrubberduck/eddy' {
  interface Domains {
    prefs: DomainType<Prefs, PrefsActions>
  }
}

// serve's message, or the files' read, with the defaults for what it leaves out.
export const prefsOf = (u: Omit<Extract<ClientUpdate, { type: 'loadout' }>, 'type'>): Prefs => ({
  ...u,
  lang: u.lang ?? 'auto',
  openLinks: u.openLinks ?? 'ask',
  openGitLinks: u.openGitLinks ?? 'ask',
  browserProfile: u.browserProfile ?? 'host',
  labs: u.labs ?? [],
  off: u.off ?? [],
  groupSteps: u.groupSteps ?? true,
  steer: u.steer ?? true,
  browsers: u.browsers ?? [],
})

export const prefs = defineDomain('prefs', [], {
  state: prefsOf({}),
  actions: {
    put: reduce((_, { input }) => input),
    set: reduce((s, { input }) => ({ ...s, ...input })),
  },
})
