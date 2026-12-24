// JSON-RPC methods of a workspace's screen (hostd/screens.ts): name -> result (rpc.ts Methods).
export interface ScreenMethods {
  // After its answer this connection is the screen's stream and no RPC: frames down (screen.ts), a JSON line for each
  // ScreenInput up. The first viewer starts the project's Chrome and opens the workspace's tab at its size; a later one
  // joins as the screen is. codecs: what the viewer takes besides jpeg, which it must take. ahead: it
  // scrolls the page by itself (screen.ts ScreenAhead). The connection ends with
  // the screen. kind browser: this host has no Chrome; sandbox: its Chrome may not start its sandbox here.
  'screen.attach': {}
}
