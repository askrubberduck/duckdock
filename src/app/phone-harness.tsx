/** @jsxImportSource react */
// The phone's tests' harness (phone.test, phone-layout.test): a screen's hooks in OpenTUI's test renderer at a width,
// its React tree kept to read, press and render to HTML.
import { testRender } from "@opentui/react/test-utils";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { all } from "./factory-harness.tsx";
import { Work } from "./work.tsx";

(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} };
export const width = (w: number) => void ((globalThis as any).innerWidth = w);
export const text = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(text).join("") : isValidElement(n) ? text((n.props as any).children) : "");
export const html = (e: ReactNode) => renderToStaticMarkup(e as ReactElement);

// A component's hooks under a Host; its tree kept to read. A component it returns (Work's item page) runs as one.
function Probe({ f, p }: { f: (p: object) => ReactNode; p: object }) {
  kept = f(p);
  return <text>page</text>;
}
let kept: ReactNode;
export async function host(render: () => ReactNode) {
  let el: ReactNode, redraw = () => {};
  function Host() {
    const [, bump] = useState(0);
    redraw = () => bump((n) => n + 1);
    const r = render();
    if (isValidElement(r) && typeof r.type === "function") return (el = null), <Probe f={r.type as never} p={r.props as object} />;
    el = r;
    return <text>x</text>;
  }
  const tree = () => el ?? kept;
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(60); redraw(); await r.renderOnce(); });
  await settle();
  return { el: tree, find: (f: (e: ReactElement<any>) => boolean) => all(tree()).filter(f), settle, done: () => r.renderer.destroy() };
}

// tickets: the client's ticket calls in place of the mock's (a test's spies).
export async function board(item?: string, tickets: object = {}) {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  state.prs.set("local/p1", await mock.call("local", "pr.list", { project: "p1" }));
  const listed = await mockTickets().list();
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) state.tickets.set(p.origin, listed);
  const client = { tickets: { ...mockTickets(), config: async () => ({ repos: {} }), ...tickets }, call: mock.call } as never;
  let open = item;
  return host(() => Work({ client, item: open, setItem: (k) => void (open = k), close() {}, openChat() {}, start() {}, factory() {},
    archive: async () => {}, menu: { on: () => ({}), dots: () => null, at() {} } }));
}


// Screens measured (phone-layout tests): each rendered into a 390×844 frame under the app's style.css, laid out by
// headless Chrome (CHROME, else the usual install paths), and per selector each match's box and computed grid columns
// read back with the page's scroll width. One Chrome for all the frames.
const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ...["google-chrome", "chromium", "chromium-browser"].map((x) => Bun.which(x))].find((x): x is string => !!x && existsSync(x));
const CSS = `file://${join(import.meta.dir, "style.css")}`;
export type Box = { x: number; y: number; w: number; h: number; cols: string; display: string };
export type Frame = { iw: number; sw: number; boxes: Record<string, Box[]> };
export async function layout(selectors: string[], screens: Record<string, string>): Promise<Record<string, Frame>> {
  if (!CHROME) throw new Error("phone layout tests need Chrome or Chromium: set CHROME to its binary");
  // a key ending in Kb: the keyboard up, 380 px of the 844 left (phone.tsx phoneDoc's html.kb and --vvh)
  const frame = (body: string, kb = false) => `<!doctype html><html class="phone${kb ? ' kb" style="--vvh: 380px' : ""}" data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${CSS}"></head><body><div id="root">${body}</div></body></html>`;
  const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const page = `<!doctype html><html><body>${Object.entries(screens).map(([k, b]) => `<iframe data-k="${k}" width="390" height="844" srcdoc="${esc(frame(b, k.endsWith("Kb")))}"></iframe>`).join("")}<pre id="out"></pre>
<script>addEventListener("load", () => { const out = {}; const sel = ${JSON.stringify(selectors)};
  for (const f of document.querySelectorAll("iframe")) { const d = f.contentDocument, w = d.defaultView, boxes = {};
    for (const s of sel) boxes[s] = [...d.querySelectorAll(s)].map((e) => { const r = e.getBoundingClientRect(), c = w.getComputedStyle(e);
      return { x: r.x, y: r.y, w: r.width, h: r.height, cols: c.gridTemplateColumns, display: c.display }; });
    out[f.dataset.k] = { iw: w.innerWidth, sw: d.documentElement.scrollWidth, boxes }; }
  document.getElementById("out").textContent = JSON.stringify(out); });</script></body></html>`;
  const dir = mkdtempSync(join(tmpdir(), "dd-phone-"));
  try {
    writeFileSync(join(dir, "page.html"), page);
    const p = Bun.spawn([CHROME, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(dir, "profile")}`,
      "--window-size=900,900", "--virtual-time-budget=5000", "--dump-dom", `file://${join(dir, "page.html")}`], { stdout: "pipe", stderr: "ignore" });
    const m = /<pre id="out">(.*?)<\/pre>/s.exec(await new Response(p.stdout).text());
    if (!m?.[1]) throw new Error("Chrome reported no layout");
    return JSON.parse(m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
