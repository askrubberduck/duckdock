---
paths:
  - "src/protocol/screen.ts"
  - "src/protocol/rpc-screen.ts"
  - "src/params-screen-schema.ts"
  - "src/hostd/cdp.ts"
  - "src/hostd/screen*.ts"
  - "src/hostd/server-screen.ts"
---

# Screens

- A workspace has one screen. `src/hostd/screens.ts` owns its viewers, the frames on the way to each, and its end.
  What a screen is stays behind `ScreenPort`. `src/hostd/screen-web.ts` is a page in Chrome.
- Chrome runs on the host, with a profile for each project (`<home>/screens/<project>`), never the human's own. hostd
  never turns its sandbox off and opens no port: CDP goes over a pipe, and hostd itself answers the helper page's
  request. A host with no Chrome is kind `browser`. One whose
  sandbox cannot start is kind `sandbox`.
- A viewer has a raw connection of its own (`screen.attach`). It sends nothing before the answer: hostd cuts a
  connection that does. It acks each frame. Past the limit on the way, only the newest picture waits.
- Each viewer has its own encoder, so a slow viewer never breaks another one's chain of delta frames.
- Ack each screencast frame once, a passed-over one too. An unacked frame stops the screencast.
- The encoder may drop a frame (`feed` gives `''`). Feed the picture again, or a last change never shows.
- Chrome runs at the same scale as its tabs (`SCREEN_SCALE`). With another one it changes the page's scale for each
  screenshot: a click meanwhile lands elsewhere, and the screencast gets false frames.
- `Page.captureScreenshot` can fail or never answer while the page navigates. `Page.navigate` in a tab whose
  `about:blank` is not in place yet can crash it.
- The human's input and the page's address never go to a log or an error's text. The address may be `http` or `https`
  only.
- The test needs a Chrome. Name one in `CHROME` if the host has none installed. Only the test turns the
  sandbox off, in a wrapper of its own.
