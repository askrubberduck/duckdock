import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { t } from "../i18n/index.ts";
import { setLinks } from "./models.tsx";
import { ConnectionPage, LocalForm } from "./settings.tsx";

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}

// As factory.test: the form's hooks in OpenTUI's test renderer, its tree read without a DOM.
test("trusting the file on an open page turns the factory switch on and locks it; an unsaved edit elsewhere stays", async () => {
  setLinks({ labs: ["factory"] }); // its section shows with the lab on
  type Layers = { file: boolean; factory?: object };
  let el: ReactNode, to = (_: Layers) => {};
  function Host() {
    const [v, setV] = useState<Layers>({ file: false });
    to = setV;
    const s = { busy: false, ok: false, err: null, go() {} } as never;
    el = LocalForm({ cur: {}, save() {}, discard() {}, s, host: "local", toEnv() {}, fileFactory: v.file, effective: v.factory ? { factory: v.factory } : {} });
    return <text>form</text>;
  }
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(20); await r.renderOnce(); });
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!;
  const sw = () => find((e) => e.props.locked !== undefined).props;
  const setup = () => find((e) => e.props.label === t("settings.project.setup"));
  await settle();
  expect([sw().on, sw().locked]).toEqual([false, false]);
  await act(async () => setup().props.set("make dev"));
  await settle();
  await act(async () => to({ file: true, factory: { wip: 1, maxUsd: 5 } }));
  await settle();
  expect([sw().on, sw().locked, sw().fac.maxUsd]).toEqual([true, true, 5]);
  expect(setup().props.value).toBe("make dev");
  await act(async () => to({ file: false, factory: { model: "x" } })); // untrusted; a local model was saved
  await settle();
  expect([sw().on, sw().locked]).toEqual([true, false]);
  await act(async () => to({ file: false })); // that model cleared and saved: the local table pruned away
  await settle();
  expect(sw().on).toBe(false);
  setLinks({ labs: [] });
});

test("Connection: an edit made while a save is out stays a draft once that save lands", async () => {
  const A = "Host b\n  HostName h", B = "Host b\n  HostName h\n  Compression yes";
  let saved = "", land = () => {};
  const client = {
    sshHost: async () => ({ raw: saved || A, own: true }),
    sshAliases: async () => [],
    setSshHost: (_: string, r: string) => new Promise<void>((ok) => (land = () => ((saved = r), ok()))),
  } as never;
  let el: ReactNode;
  function Host() {
    el = ConnectionPage({ client, host: "b" });
    return <text>page</text>;
  }
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(20); await r.renderOnce(); });
  const form = () => all(el).find((e) => e.props.raw !== undefined && e.props.set)!.props;
  const dirty = () => all(el).find((e) => e.props.label === t("host.saveReconnect"))!.props;
  await settle();
  await act(async () => form().set("Host b\n  HostName h2"));
  await settle();
  await act(async () => dirty().save());
  await act(async () => form().set(B)); // typed while the save is out
  await settle();
  await act(async () => land());
  await settle();
  expect(form().raw).toBe(B);
  expect(dirty().on).toBe(true);
});
