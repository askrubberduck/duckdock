// The layout tests' harness (phone-layout.test, desktop-layout.test): screens' markup in frames under the app's style.css,
// laid out by headless Chrome (CHROME, else the usual install paths), their boxes read back. One Chrome per call.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ...["google-chrome", "chromium", "chromium-browser"].map((x) => Bun.which(x))].find((x): x is string => !!x && existsSync(x));
const CSS = `file://${join(import.meta.dir, "style.css")}`;

// What every frame reports: the page's scroll width, and per selector each match's box, computed grid columns and gap,
// and its own scroll and client widths (a scroller that scrolls sideways).
export type Box = { x: number; y: number; w: number; h: number; cols: string; gap: number; pl: number; display: string; sw: number; cw: number };
export type Frame = { iw: number; sw: number; boxes: Record<string, Box[]> };

// Each screen in its own frame, 390×844 under html.phone, or desktop at the width its key ends in (`ticket@1440`).
// A key ending in Kb: the keyboard up, 380 px of the 844 left (phone.tsx phoneDoc's html.kb and --vvh).
export async function layout(screens: Record<string, string>, sel: string[]): Promise<Record<string, Frame>> {
  if (!CHROME) throw new Error("the layout tests need Chrome or Chromium: set CHROME to its binary");
  const dir = mkdtempSync(join(tmpdir(), "dd-layout-"));
  try {
    const frame = (k: string, body: string) => {
      const cls = k.includes("@") ? "" : `phone${k.endsWith("Kb") ? ' kb" style="--vvh: 380px' : ""}`;
      return `<!doctype html><html class="${cls}" data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${CSS}"></head><body><div id="root">${body}</div></body></html>`;
    };
    const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const page = `<!doctype html><html><body>${Object.entries(screens).map(([k, b]) => `<iframe data-k="${k}" width="${k.split("@")[1] ?? 390}" height="844" srcdoc="${esc(frame(k, b))}"></iframe>`).join("")}<pre id="out"></pre>
<script>addEventListener("load", () => { const out = {}; const sel = ${JSON.stringify(sel)};
  for (const f of document.querySelectorAll("iframe")) { const d = f.contentDocument, w = d.defaultView, boxes = {};
    for (const s of sel) boxes[s] = [...d.querySelectorAll(s)].map((e) => { const r = e.getBoundingClientRect(), c = w.getComputedStyle(e);
      return { x: r.x, y: r.y, w: r.width, h: r.height, cols: c.gridTemplateColumns, gap: parseFloat(c.columnGap) || 0, pl: parseFloat(c.paddingLeft) || 0, display: c.display, sw: e.scrollWidth, cw: e.clientWidth }; });
    out[f.dataset.k] = { iw: w.innerWidth, sw: d.documentElement.scrollWidth, boxes }; }
  document.getElementById("out").textContent = JSON.stringify(out); });</script></body></html>`;
    writeFileSync(join(dir, "page.html"), page);
    const p = Bun.spawn([CHROME, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(dir, "profile")}`,
      "--window-size=900,900", "--virtual-time-budget=5000", "--dump-dom", `file://${join(dir, "page.html")}`], { stdout: "pipe", stderr: "ignore" });
    const dom = await new Response(p.stdout).text();
    const m = /<pre id="out">(.*?)<\/pre>/s.exec(dom);
    if (!m?.[1]) throw new Error("Chrome reported no layout");
    return JSON.parse(m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A grid's tracks, [start, end] each, from its computed columns: what a child must stay inside.
export const tracks = (g: Box) => {
  let x = g.x + g.pl;
  return g.cols.split(" ").map((c) => { const t = [x, x + parseFloat(c)] as const; x = t[1] + g.gap; return t; });
};
export const inside = (b: Box, [l, r]: readonly [number, number]) => b.x >= l - 0.5 && b.x + b.w <= r + 0.5;
export const overlap = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

// The fixtures that widen a column if they can (DD-70): a 200-char unbreakable title, a 120-char branch name, a wide
// code block. stretch puts them into the mock's data: ENG-142's title and branch, the factory items' titles; the
// ticket page's body gets the code block and a subtask with the long title.
export const LONG_TITLE = "Unbreakable".repeat(19).slice(0, 200);
export const LONG_BRANCH = `eng-142_${"b".repeat(112)}`; // still names ENG-142, its card the same
export const WIDE_CODE = "```ts\n" + `const wide = "${"w".repeat(300)}";\n` + "```";
const swap = (s: string) => s.replaceAll("Fix the login redirect loop", LONG_TITLE).replaceAll("eng-142-fix-login-redirect", LONG_BRANCH)
  .replace(/^([A-Z]+-\d+): fix it$/, `$1: ${LONG_TITLE}`);
export const stretch = <T>(x: T): T =>
  typeof x === "string" ? swap(x) as T
  : Array.isArray(x) ? x.map(stretch) as T
  : x && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, stretch(v)])) as T
  : x;
export const stretchView = <T extends { body: string; children?: object[]; ticket: object }>(v: T): T =>
  stretch({ ...v, body: `${v.body}\n\n${WIDE_CODE}`, children: v.children ?? [{ ...v.ticket, key: "ENG-999", title: LONG_TITLE }] });
