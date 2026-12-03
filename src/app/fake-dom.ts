// The document the app's tests use where they render without a DOM (OpenTUI's test renderer): a popover's outside-press
// listeners, and the root element prefs.ts sets lang and theme on as it loads. One fake for every such file: bun runs
// several test files in one process, and a later file's first import of prefs.ts meets the fake an earlier file left.
export const fakeDocument = () =>
  void ((globalThis as { document?: unknown }).document ??= {
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    documentElement: { dataset: {} },
  })
