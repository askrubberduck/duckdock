import { prefsOf } from '../client/domains/prefs.ts'
import {
  DOCK,
  type Links,
  prefsNow,
  readAllMarks,
  readNotify,
  readStatusLine,
  watchLoadout,
  writeLinks,
} from '../client/prefs.ts'
import { report, scope, setPrefs } from '../client/scope.ts'

// The prefs domain from prefs.json and dock.json, again on each change of either (serve sends the app its message);
// the board domain's marks from prefs.json too (another TUI's read or mute).
// changed: what re-renders the readers outside a hook.
export function followPrefs(log: (s: string) => void, changed: () => void) {
  const put = () => {
    void scope
      .emit('prefs.put', { ...prefsOf(prefsNow(log)), notify: readNotify(), statusLine: readStatusLine() })
      .catch(report)
    void scope.emit('board.feed', readAllMarks()).catch(report)
  }
  put()
  const stops = [watchLoadout(() => (put(), changed())), watchLoadout(() => (put(), changed()), DOCK)]
  return () => stops.forEach((f) => f())
}

// A TUI's change of the prefs: into the file, and the domain at once (a second change reads the first's).
export function saveLinks(v: Links) {
  writeLinks(v)
  setPrefs(Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)))
}
