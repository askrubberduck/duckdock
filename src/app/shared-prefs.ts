import type { Slot } from '../client/agents/models.ts'
// The preferences that the app shares with the TUI through serve's file (client/prefs.ts): the models' slots, the language,
// links, labs and what this device may open. prefs.ts holds the ones of this window alone (localStorage).
import { prefsOf } from '../client/domains/prefs.ts'
import { notify } from '../client/notices.ts'
import type { Links } from '../client/prefs.ts'
import { labOn, prefsRead, report, scope, setPrefs } from '../client/scope.ts'
import { changed, msg } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import { MAX_SLOTS } from '../lib/client-choices.ts'
import { applyLang } from './prefs.ts'
import { isRemote } from './tauri.ts'

// The loadout lives in serve's prefs file (client/prefs.ts), shared with the TUI; serve sends it on connect and
// on every change (the prefs domain); none set: empty.
let save = (_: Slot[]) => {}
export const loadout = (): Slot[] => prefsRead().loadout ?? []
export function setLoadout(l: Slot[]) {
  const next = l.slice(0, MAX_SLOTS)
  setPrefs({ loadout: next })
  changed()
  save(next)
}
// Settings › General's language, links and browser through the host, in the same file (serve sends them with the
// loadout, and the browsers installed on its machine).
let saveLinks = (_: Links) => {}
export const openLinks = () => prefsRead().openLinks
export const openGitLinks = () => prefsRead().openGitLinks
export const hostBrowsing = prefsRead
export const lab = labOn
// Terminals are offered: always but on a paired device, there with its permission (serve refuses it anyway).
export const terminals = () => !isRemote || !!prefsRead().term
// So with a workspace's screen, behind its lab.
export const screens = () => lab('browser') && (!isRemote || !!prefsRead().screen)
// Settings › Agents: a chat folds back-to-back steps (dock.json's).
export const groupSteps = () => prefsRead().groupSteps
// Settings › Agents: a send mid-turn goes into the running turn (dock.json's).
export const steers = () => prefsRead().steer
export const offHosts = () => prefsRead().off
export function setLinks(v: Links) {
  setPrefs(v)
  applyLang(prefsRead().lang)
  changed()
  saveLinks(v)
}
// langSet: the language that the file's lang resolves to changed (serve --remote's push phrase follows it, pushAgain).
export function syncLoadout(
  client: Pick<Client, 'on'> & {
    setLoadout(l: Slot[]): Promise<unknown>
    setLinks?(v: Links): Promise<unknown>
  },
  langSet?: () => unknown,
) {
  save = (l) => void client.setLoadout(l).catch((e) => notify(t('loadout.notSaved', { err: msg(e) })))
  saveLinks = (v) => void client.setLinks?.(v).catch((e) => notify(e))
  return client.on((u) => {
    if (u.type !== 'loadout') return
    const { type: _, ...sent } = u
    void scope.emit('prefs.put', prefsOf(sent)).catch(report)
    const was = locale()
    applyLang(prefsRead().lang)
    if (locale() !== was) langSet?.()
    changed()
  })
}
