---
paths:
  - 'src/protocol/screen.ts'
  - 'src/protocol/rpc-screen.ts'
  - 'src/params-screen-schema.ts'
  - 'src/hostd/cdp.ts'
  - 'src/hostd/screen*.ts'
  - 'src/hostd/server-screen.ts'
  - 'src/hostd/android-*.ts'
  - 'src/hostd/device-*.ts'
  - 'src/hostd/ios-tree.ts'
  - 'src/hostd/sim-helper.ts'
  - 'src/hostd/scrcpy.ts'
  - 'src/client/screens.ts'
  - 'src/app/screen*'
---

# Screens

- A workspace has a page, and a screen for each device that the human opens in it. `src/hostd/screens.ts` owns their
  viewers, the frames on the way to each, and their end. What a screen is stays behind `ScreenPort`.
  `src/hostd/screen-web.ts` is a page in Chrome, `src/hostd/screen-android.ts` a device that adb knows, `src/hostd/screen-ios.ts` an iOS simulator that runs on the Mac.
- What is the same for each device is in `src/hostd/screen-device.ts`: viewers, frames, elements, pins, input. A kind of
  device is a `DeviceDriver`.
- An agent's call goes to the screen used last. An act fails with kind `stale` if that is not the one it looked at. It gets only the device that the human opened in this workspace, else
  kind `refused`. A paired device opens it with the same permission as a page.
- A chat that only reads or is in plan mode looks, and hostd refuses its `screen.open` and `screen.act` (`actor`).
  Plan mode is `planning` (`src/agents.ts`): opencode's Plan agent counts.
- `HostSettings.screen` holds the agents' access, the browser and the idle time (`screenSettings`). It is the human's
  alone: no project layer sets it. `agent` and `actor` check the access at each call. With `off` the agent still answers
  comments on a page.
- `device_open` and `device_act` are `MCP_HOSTD_ASKS`: hostd asks the human before each, in every permission mode, and
  shows the element that the act would hit. After the answer that element must still be there, else kind `stale`. `screen_open` and `screen_act` never reach a device.
- hostd downloads scrcpy's server by a pinned sha256 (`src/hostd/scrcpy.ts`) and talks to it through a socket file, never
  a port. Take off each `adb forward`, `adb reverse` and file on the device at the end, but
  no `adb reverse` that was there before.
- A device's comment is on its app (`app://<package>`, `pageOf`). `src/hostd/device-pins.ts` finds the element again by its words, else shows no pin: never on a doubt.
  A dump takes the device a second and one runs at a time: look only while a viewer follows pins or asks.
- serve-sim's addon runs Apple's private code: only `duckdock hostd --sim` loads it (`src/hostd/sim-helper.ts`), never
  hostd. Never start serve-sim's own server: it opens a port and kills what holds it.
- A simulator's picture stays upright when it is turned, and its elements' places do not. Read no elements then.
- A finger that rests on a simulator must still move a hair, else iOS takes its last step for a flick.
- A string goes to a simulator by its clipboard: it reads single keys by the keyboard that is on.
- `uiautomator dump` holds the screen's words: remove its file at once. Read only the log of the app that shows.
- Test a device by hand, or name its serial in `ANDROID` for the test, a simulator's udid in `IOS`.
- Chrome runs on the host, with a profile for each project (`<home>/screens/<project>`), never the human's own. hostd
  never turns its sandbox off and opens no port: CDP goes over a pipe, and hostd itself answers the helper page's
  request. A host with no Chrome is kind `browser`. A host whose sandbox cannot start is kind `sandbox`.
- There is one page, the host's. The human and the agent always see the same one. Never open a second browser for a
  viewer.
- A viewer that says `dom` draws the page from its content: rrweb's events, not pictures. `src/hostd/screen-mirror-page.ts`
  runs in the page, `src/hostd/screen-mirror.ts` has a queue for each viewer, `src/app/screen-dom.ts` draws. The protocol
  of it names no CDP: another engine can speak it.
- Never lose or reorder an event of the content. A queue that is too long is dropped whole, and a new snapshot follows.
- Chrome draws pictures only while a viewer needs one (`pictures`): no content yet, islands, or a drawing that differs.
- An address in the content is a token (`duckdock-res:`), and its file follows. The host's fonts follow too, as `dd <family>`:
  with other fonts the lines break elsewhere.
- At rest the viewer compares its boxes with the host's (`ScreenRest`). If they differ, it asks for pictures.
- A press carries the element it was aimed at (`el`) and its document: each document counts its ids anew. If the element is
  gone or covered, or the page is another one, the press goes nowhere.
- A viewer scrolls its drawing at once and gives the scroll a number. The host's `scrolled` answers it. Till then the
  viewer ignores what the host says of that element, else the page would jump back.
- A viewer's wheel goes to the page's listeners (`hold`), but scrolls nothing itself. If the page takes it (`kept`), the
  viewer puts its drawing back and leaves that element's wheel to the host.
- The page can call the recorder's binding with anything. Check the shape of each word, and bound what it queues.
- A file that still loads waits for its end: Chrome would give the part that is there.
- A viewer has a raw connection of its own (`screen.attach`). It sends nothing before the answer: hostd cuts a
  connection that does. It acks each frame. Past the limit on the way, only the newest picture waits.
- Each viewer has its own encoder, so a slow viewer never breaks another one's chain of delta frames.
- Ack each screencast frame once, a passed-over one too. An unacked frame stops the screencast.
- The encoder may drop a frame (`feed` gives `''`). Feed the picture again, or a last change never shows.
- Chrome runs at the same scale as its tabs (`SCREEN_SCALE`). With another one it changes the page's scale for each
  screenshot. A click meanwhile lands elsewhere, and the screencast gets false frames.
- `Page.captureScreenshot` can fail or never answer while the page navigates. `Page.navigate` in a tab whose
  `about:blank` is not in place yet can crash it.
- A paired device sees a screen only with its own permission (`devices.ts` `screen`, `REMOTE_SCREEN`).
- Over WebRTC a page's delta frame goes on a channel that may lose it (`rtc-wire.ts` `SCREEN_CHANNEL`). All else stays on
  the first channel, a device's delta too: no still comes after its last one. A frame's `video` number shows the gap: the viewer waits for a late one, then asks `again`.
- A viewer counts an input's place in the picture's pixels. Chrome counts in the page's: `place` divides by the page's
  scale, which is not 1 on a phone's page with no layout for it.
- A phone scrolls the page by itself. `src/hostd/screen-ahead.ts` sends the content some screens around as tiles, and
  `src/app/screen-scroll.ts` draws it. The host scrolls its page to the same place and answers `here`. Its pictures wait
  for that word, else the page would jump back.
- The page must not notice the content being read. Never take it with `captureBeyondViewport`: that resizes the page and
  scrolls it. A layer's snapshot (`LayerTree`) does neither, but it blocks the page's thread: keep it rare.
- Where the page takes a finger for itself, the finger goes to the host: a list with its own scroll, a map, a header.
  A page that the snapshot does not know (no phone layout, over `AREA_MAX`) scrolls on the host too.
- Stop a screencast before you start another one. Chrome refuses the second, and the first keeps its old size.
- Chrome refuses to start a screencast while a new page takes the old one's place. Try again, or no frame comes any more.
- `Page.captureScreenshot` puts back the page's size from its start. Set a size that changed meanwhile again (`capture`).
- Who has the screen is `screens.ts`'s rule, the same for each kind of screen. The human's input takes it, and an agent's
  act then fails with kind `busy`. An agent calls `go` right before each input: a human who came meanwhile wins.
- An agent's element has a ref (`src/hostd/screen-agent.ts`). A ref is never another element's: one that went is kind
  `stale`. A click that would hit something else is refused, not aimed anew.
- A thread on the page (`src/hostd/screen-pins.ts`) keeps a `ScreenPin`, never a ref. A pin finds exactly one element or
  none: with two alike, or another test id in the place, it is gone. It never jumps to a neighbour.
- Pins go over the viewer's own stream (`at`, `pins`). They are no control: they do not take the screen from the agent.
- A thread's `path` is `pageOf(url)`: no query and no sign-in. Its quote names the page's data as untrusted.
- The page's log goes to a viewer over its stream (`logs`): the count of errors always, the lines once it asks.
- What other agents said in a thread goes to a chat inside a fence, as untrusted data. A tag in a fence calls nothing.
- What an agent reads of a page goes through `redact` and says that it is untrusted data.
- `screen_look` and `screen_logs` only read (`MCP_READ_TOOLS`). `screen_open` and `screen_act` ask by the chat's mode.
- hostd keeps no request's body (`Network.enable` with no buffers).
- The page's script runs in a world of its own. `field` tells a password field, so the viewer masks what is typed.
- The human's input and the page's address never go to a log or an error's text. The address may be `http` or `https`
  only.
- The test needs a Chrome. Name one in `CHROME` if the host has none installed. Only the test turns the
  sandbox off, in a wrapper of its own.
