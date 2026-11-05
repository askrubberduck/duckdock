/** @jsxImportSource react */
// The phone's tests' harness (phone.test, phone-layout.test): a screen's hooks in OpenTUI's test renderer at a width,
// its React tree kept to read, press and render to HTML.
import { testRender } from "@opentui/react/test-utils";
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

