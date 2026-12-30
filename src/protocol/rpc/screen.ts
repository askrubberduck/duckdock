import type { ProjectId } from '../../schema/params/params.ts'
import type { ScreenDevice, ScreenLog, ScreenPage } from '../screen.ts'

// JSON-RPC methods of a workspace's screen (hostd/screens/screens.ts): name -> result (rpc/rpc.ts Methods).
export interface ScreenMethods {
  // After its answer this connection is the screen's stream and no RPC: frames down (screen.ts), a JSON line for each
  // ScreenInput up. The first viewer starts the project's Chrome and opens the workspace's tab at its size; a later one
  // joins as the screen is. codecs: what the viewer takes besides jpeg, which it must take. ahead: it
  // scrolls the page by itself (screen.ts ScreenAhead). The connection ends with
  // the screen. kind browser: this host has no Chrome; sandbox: its Chrome may not start its sandbox here.
  // device: that device's screen in place of the page (a ScreenDevice's id); it has a size of its own.
  'screen.attach': {}
  // The devices connected to this host.
  'screen.devices': ScreenDevice[]
  // The human's «Clear profile»: the project's Chrome ends, and its logins, cookies and storage go. Its viewers' streams
  // end; the next one opens a new Chrome.
  'screen.clear': {}
  // The projects that have a Chrome profile here, with its size on disk.
  'screen.profiles': { project: ProjectId; bytes: number }[]
  // The MCP tools of an agent, on its own workspace's screen. Each waits for the one before it. kind refused: the
  // screen is off, HostSettings.screen gives agents no such access, or a chat that only reads would act; absent: nothing is open there; busy: the human used the screen
  // a moment ago; stale: the page has no such element now.
  // tree: a line for each element, with its ref. shot: a JPEG in base64, a pixel for a CSS pixel.
  'screen.look': { page: ScreenPage; tree: string; shot?: string }
  'screen.logs': { page: ScreenPage; logs: ScreenLog[] }
  'screen.open': ScreenPage
  'screen.act': ScreenPage
}
