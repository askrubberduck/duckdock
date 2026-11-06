/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { act } from "react";
import { t } from "../i18n/index.ts";
import { key } from "./factory-harness.tsx";
import { links } from "./markdown.tsx";
import { host } from "./phone-harness.tsx";
import { ViewPane, type ShownView } from "./view.tsx";

// The view overlay in OpenTUI's test renderer, its tree read without a DOM (as phone.test).
const v: ShownView = { host: "box", port: 4100, name: "floorplan", target: "DD-81", at: { project: "p1", key: "DD-81" } };
const mount = async (client: object, close = () => {}) => {
  const h = await host(() => <ViewPane client={client as never} v={v} close={close} />);
  const button = (label: string) => h.find((e) => (e.type === "button" || e.props.icon) && (e.props.title === label || e.props.label?.startsWith(label) || [e.props.children].flat().includes(label)))[0]!; // IconButton: its label
  return { ...h, frame: () => h.find((e) => e.type === "iframe")[0], button, press: async (label: string) => (await act(async () => button(label).props.onClick()), await h.settle()) };
};

test("a view opens in an iframe of its forwarded port; Esc and ✕ close it; Open in browser is the old link", async () => {
  const forwards: [string, number][] = [];
  let closed = 0;
  const m = await mount({ forwardPort: async (h: string, p: number) => (forwards.push([h, p]), { port: 4100 }) }, () => void closed++);
  expect(forwards).toEqual([["box", 4100]]);
  const f = m.frame()!;
  expect(f.props.src).toBe("http://127.0.0.1:4100/");
  expect(f.props.sandbox).toBe("allow-scripts allow-same-origin allow-forms allow-popups allow-downloads");
  expect(m.find((e) => e.props.className === "spin").length).toBe(1); // loading
  await act(async () => f.props.onLoad());
  await m.settle();
  expect(m.find((e) => e.props.className === "spin").length).toBe(0);

  const opened: [string, string?][] = [], was = links.open;
  links.open = (url, h) => void opened.push([url, h]);
  try {
    await m.press(t("view.browser"));
  } finally {
    links.open = was;
  }
  expect(opened).toEqual([["http://localhost:4100", "box"]]);

  await key("Escape");
  expect(closed).toBe(1);
  await m.press(t("settings.close"));
  expect(closed).toBe(2);
  m.done();
});

test("a failed forward shows why and Open in browser; Rebuild runs the view, then loads it again", async () => {
  let ok = false;
  const calls: string[] = [];
  const m = await mount({
    forwardPort: async () => (ok ? { port: 4200 } : Promise.reject(new Error("Could not open a tunnel to box: refused"))),
    call: async (_h: string, method: string, p: object) => (calls.push(`${method} ${JSON.stringify(p)}`), method === "view.run" ? { name: "floorplan", state: "ready", stage: "manual" } : { port: 4101 }),
  });
  expect(m.frame()).toBeUndefined();
  expect(m.find((e) => e.props.children === "Could not open a tunnel to box: refused").length).toBe(1);
  expect(m.find((e) => e.type === "button" && e.props.children === t("view.browser")).length).toBe(2); // the bar's and the error's
  ok = true;
  await m.press(t("view.rebuildTip"));
  await m.settle();
  const p = JSON.stringify({ project: "p1", key: "DD-81", name: "floorplan" });
  expect(calls).toEqual([`view.run ${p}`, `view.open ${p}`]);
  expect(m.frame()?.props.src).toBe("http://127.0.0.1:4200/");
  m.done();
});
