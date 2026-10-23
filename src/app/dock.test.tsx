import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, type ReactElement, type ReactNode, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Workspace } from "../protocol.ts";
import { t } from "../i18n/index.ts";
import { Dock, type DockWs, type Docked, Side, useDock, useScripts } from "./dock.tsx";
import { Panel } from "./panel.tsx";
import { prefs, setPrefs } from "./settings.tsx";

// The dock's state runs in OpenTUI's test renderer (its hook is renderer-agnostic); Dock itself is a plain function of
// that state, so its tree is read, and its buttons pressed, without a DOM.
const calls: [string, unknown][] = [];
const ptys: string[][] = [];
const client = {
  call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), m === "script.list" ? { run: [] } : {}),
  on: () => () => {},
  openPty: async (_h: string, argv: string[]) => (ptys.push(argv), { write() {}, resize() {}, close() {} }),
} as never;
const w1: DockWs = { host: "local", id: "w1", dir: "/src/w1" };
const ws = (x: DockWs) => ({ id: x.id, dir: x.dir, projectId: "p", name: x.id, mode: "worktree" }) as Workspace;

async function mount(at: DockWs) {
  let d!: Docked, refreshed = 0, setAt = (_: DockWs) => {};
  function Host() {
    const [cur, set] = useState(at);
    setAt = set;
    d = useDock(client, cur, () => refreshed++);
    return <text>dock</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  await frame();
  return {
    get d() { return d; }, get refreshed() { return refreshed; }, frame,
    move: async (x: DockWs) => (setAt(x), await frame()),
    tree: (x = w1) => Dock({ client, d, host: x.host, ws: ws(x), tick: 0 }),
    side: (panel: ReactNode) => renderToStaticMarkup(<Side client={client} d={d} host="local" ws={ws(w1)} tick={0} panel={panel} />),
    done: () => s.renderer.destroy(),
  };
}
// The elements in a tree (component elements are not expanded).
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}
const labels = (n: ReactNode) => all(n).filter((e) => e.type === "button").map((e) => String(e.props.children));
const plus = (n: ReactNode) => all(n).find((e) => e.props.label === t("dock.newTerm"))!;

test("the dock shows a workspace's Setup and Run tabs; + opens a terminal tab in its dir, + again a second", async () => {
  const m = await mount(w1);
  expect(labels(m.tree())).toEqual(["setup", "run"]);
  // the scripts' part each tab shows: Setup's, then Run's once pressed
  const parts = () => all(m.tree()).flatMap((e) => (e.props.part ? [[e.props.part, e.props.host, e.props.ws.id]] : []));
  expect(parts()).toEqual([["setup", "local", "w1"]]);
  await act(async () => all(m.tree()).find((e) => e.props.children === "run")!.props.onClick());
  await m.frame();
  expect(parts()).toEqual([["run", "local", "w1"]]);
  await act(async () => plus(m.tree()).props.onClick());
  await m.frame();
  expect(parts()).toEqual([]); // a terminal shows instead
  await act(async () => plus(m.tree()).props.onClick());
  await m.frame();
  expect(labels(m.tree())).toEqual(["setup", "run", "shell 1", "shell 2"]);
  expect(m.d.tab).toBe(m.d.mine[1]!.tid); // the new one shows
  const html = renderToStaticMarkup(m.tree());
  expect(html).toContain('class="dock"');
  expect(all(m.tree()).filter((e) => e.props.argv).map((e) => [e.props.argv.join(" "), e.props.active])).toEqual([
    ["tmux new -A -s dd-w1-1 -c /src/w1", false],
    ["tmux new -A -s dd-w1-2 -c /src/w1", true],
  ]);
  m.done();
});

test("closing a terminal tab ends its tmux session; one whose shell exited just goes; numbers are reused", async () => {
  const m = await mount(w1);
  await act(async () => (m.d.add(), m.d.add()));
  await m.frame();
  const [a, b] = m.d.mine;
  ptys.length = 0;
  await act(async () => m.d.close(a!));
  await m.frame();
  expect(ptys).toEqual([["tmux", "kill-session", "-t", "dd-w1-1"]]);
  await act(async () => m.d.close(b!, true));
  await m.frame();
  expect(ptys).toEqual([["tmux", "kill-session", "-t", "dd-w1-1"]]);
  expect(m.d.tab).toBe("run");
  await act(async () => m.d.add());
  await m.frame();
  expect(labels(m.tree())).toEqual(["setup", "run", "shell 1"]);
  m.done();
});

test("another workspace shows its own tabs; the first one's terminals stay mounted, hidden", async () => {
  const m = await mount(w1);
  await act(async () => m.d.add());
  await m.frame();
  const w2 = { host: "local", id: "w2", dir: "/src/w2" };
  await m.move(w2);
  expect(m.d.tab).toBe("setup");
  expect(labels(m.tree(w2))).toEqual(["setup", "run"]);
  expect(all(m.tree(w2)).filter((e) => e.props.argv).map((e) => e.props.active)).toEqual([false]);
  await m.move(w1);
  expect(labels(m.tree())).toEqual(["setup", "run", "shell 1"]);
  m.done();
});

// ⌘R is the run command (main.tsx): the default script's dock.run, or dock.stop while it runs.
test("⌘R's run and stop show the Run tab in an opened dock, then refresh", async () => {
  const m = await mount(w1);
  setPrefs({ dockOpen: false });
  calls.length = 0;
  await act(async () => void m.d.run("dev"));
  await m.frame();
  expect([m.d.tab, prefs().dockOpen]).toEqual(["run", true]);
  expect(calls).toEqual([["script.run", { workspace: "w1", name: "dev" }]]);
  expect(m.refreshed).toBe(1);
  await act(async () => (m.d.show("setup"), setPrefs({ dockOpen: false })));
  await act(async () => void m.d.stop(["dev"]));
  await m.frame();
  expect([m.d.tab, prefs().dockOpen]).toEqual(["run", true]);
  expect(calls.at(-1)).toEqual(["script.stop", { workspace: "w1", name: "dev" }]);
  m.done();
});

test("⌘J hides and shows the dock; hidden, it renders nothing visible", async () => {
  const m = await mount(w1);
  setPrefs({ dockOpen: true });
  m.d.toggle();
  expect(prefs().dockOpen).toBe(false);
  expect(m.tree().props.style.display).toBe("none");
  m.d.toggle();
  expect(m.tree().props.style.display).toBe("flex");
  m.done();
});

// main.tsx renders Side with the Panel, or null while it is closed (⌘D).
test("the dock sits in the right column under the panel; either shows alone; with neither the column hides", async () => {
  const m = await mount(w1);
  const panel = <Panel client={client} host="local" ws={ws(w1)} tick={0} tab="status" setTab={() => {}} refresh={() => {}} editor={() => {}} close={() => {}}
    pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }} confirm={() => {}} />;
  const shown = (html: string) => [html.match(/^<aside class="right" style="([^"]*)"/)?.[1]?.includes("display:flex"),
    html.includes('class="panel"'), /class="dock" style="[^"]*display:flex/.test(html)];
  setPrefs({ dockOpen: true });
  const both = m.side(panel);
  expect(shown(both)).toEqual([true, true, true]);
  expect(both.indexOf('class="panel"')).toBeLessThan(both.indexOf('class="dock"'));
  expect(shown(m.side(null))).toEqual([true, false, true]);
  setPrefs({ dockOpen: false });
  expect(shown(m.side(panel))).toEqual([true, true, false]);
  expect(shown(m.side(null))).toEqual([false, false, false]);
  setPrefs({ dockOpen: true });
  m.done();
});

test("the right panel has no Scripts tab: the scripts moved to the dock", () => {
  const html = renderToStaticMarkup(
    <Panel client={client} host="local" ws={ws(w1)} tick={0} tab="status" setTab={() => {}} refresh={() => {}} editor={() => {}} close={() => {}}
      pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }} confirm={() => {}} />,
  );
  const tabs = [...html.matchAll(/<button class="(?:on)?">([^<]+)<\/button>/g)].map((x) => x[1]);
  expect(tabs).toEqual(["all files", "changes", "PR", "status"]);
});

// Another client started a script: only hostd's count on the workspace changes, and the list (the header's Run, the
// running strip) is fetched again.
test("the workspace's run scripts are re-listed when its count of running ones changes", async () => {
  let setRunning = (_: number | undefined) => {}, list: unknown[] = [];
  const lister = { call: async (_h: string, m: string) => (calls.push([m, null]), { run: [{ name: "dev", running: calls.length > 1 }] }) } as never;
  function Host() {
    const [running, set] = useState<number | undefined>();
    setRunning = set;
    list = useScripts(lister, { host: "local", id: "w1", running }, 0);
    return <text>scripts</text>;
  }
  calls.length = 0;
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  await frame();
  expect([calls.length, list]).toEqual([1, [{ name: "dev", running: false }]]);
  await act(async () => setRunning(1));
  await frame();
  expect([calls.length, list]).toEqual([2, [{ name: "dev", running: true }]]);
  s.renderer.destroy();
});
