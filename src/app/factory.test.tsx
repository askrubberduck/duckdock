import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { EnqueueForm, Factory } from "./factory.tsx";

// As work.test: the screen's hooks in OpenTUI's test renderer, its tree read and pressed without a DOM.
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}

test("the factory on the mock: items by state; requeue a waiting one; halt; a ticket put on the line from its key", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  let el: ReactNode, form: ReactNode, redraw = () => {}; // state.hosts is no React state: redraw after changing it
  function Host() {
    const [, bump] = useState(0);
    redraw = () => bump((n) => n + 1);
    el = Factory({ client, close() {}, openChat() {} });
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-142" }, done() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  const press = async (label: string, row?: string) => {
    const scope = row ? all(el).find((e) => e.props["data-key"] === row)!.props.children : el;
    await act(async () => all(scope).find((e) => e.type === "button" && [e.props.children].flat().includes(label))!.props.onClick());
    await settle();
  };
  const stateOf = (k: string) => all(el).find((e) => e.props["data-key"] === k)?.props["data-state"];
  await settle();
  expect(["ENG-160", "ENG-161", "ENG-162"].map(stateOf)).toEqual(["pr", "waiting-human", "queued"]);
  expect(renderToStaticMarkup(el as ReactElement)).toContain("https://github.com/me/demo/pull/48");

  await press("Queue again", "ENG-161");
  expect(stateOf("ENG-161")).toBe("queued");
  const log = renderToStaticMarkup(el as ReactElement);
  expect(log.indexOf("waiting-human → queued")).toBeGreaterThan(-1);
  expect(log.indexOf("waiting-human → queued")).toBeLessThan(log.indexOf("· → pr")); // newest first
  expect(all(el).filter((e) => e.props["data-key"] === "ENG-160").flatMap((r) => all(r.props.children)).some((e) => e.type === "button" && e.props.children === "Queue again")).toBe(false); // only a waiting item

  await press("Halt");
  expect(renderToStaticMarkup(el as ReactElement)).toContain("halted");
  await press("Resume");
  expect(renderToStaticMarkup(el as ReactElement)).not.toContain(">halted<");

  // pre: the form loaded ENG-142's text for the human to read; Enqueue puts it on the line
  const prompt = all(form).find((e) => e.type === "textarea")!;
  expect(prompt.props.value).toContain("Users who sign in from a deep link");
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  const on = (await mock.call("local", "factory.list", { project: "p1" })).items.find((i) => i.key === "ENG-142");
  // its host gone: the form keeps the project picked and enqueues nothing, never another project in its place
  const type = async (tag: string, value: string) => { await act(async () => all(form).find((e) => e.type === tag)!.props.onChange({ target: { value } })); await settle(); };
  await type("input", "ENG-151"), await type("textarea", "fix it");
  const submit = () => all(form).find((e) => e.type === "button" && e.props.type === "submit")!.props.disabled;
  expect(submit()).toBe(false);
  state.hosts = state.hosts.map((h) => (h.name === "local" ? { ...h, connected: false } : h));
  await act(async () => redraw());
  await settle();
  expect(all(form).find((e) => e.type === "select")!.props.value).toBe("local/p1");
  expect(submit()).toBe(true);
  expect([on?.state, on?.prompt.includes("deep link")]).toEqual(["queued", true]);
  s.renderer.destroy();
});
