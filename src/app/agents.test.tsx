/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, type ReactNode } from "react";
import { createMockClient } from "../client/mock.ts";
import { TYPESAFE_KEY } from "../protocol.ts";
import { all } from "./factory-harness.tsx";
import { defaultModel, TypeSafeRow } from "./agents.tsx";

// Settings › Agents' row names an agent's default model: the loadout's slot, else the host's setting, else the CLI's own.
test("defaultModel: loadout slot, then host setting, then the CLI's default", () => {
  const list = {
    models: [
      { id: "opus", name: "Opus 5.5", provider: "", efforts: ["low", "high"], isDefault: true },
      { id: "sonnet", name: "Sonnet 5.5", provider: "", efforts: [] },
    ],
    fetchedAt: 0,
  } as never;
  expect(defaultModel(list, { agent: "claude", model: "sonnet", effort: "low" }, { model: "opus" })).toBe("Sonnet 5.5");
  expect(defaultModel(list, undefined, { model: "sonnet" })).toBe("Sonnet 5.5");
  expect(defaultModel(list, undefined, {})).toBe("Opus 5.5");
  expect(defaultModel(undefined, undefined, { model: "x" })).toBe("x");
  expect(defaultModel(undefined, undefined, {})).toBeUndefined();
});

// The TypeSafe row: its chip no key, then key set once the key is saved as the host secret; model and URL saved to HostSettings.typesafe.
test("TypeSafe row: key set by secret.set, model and base URL by setHost typesafe", async () => {
  const mock = createMockClient(),
    patches: unknown[] = [];
  const client = { call: mock.call } as never,
    h = { name: "local", connected: true } as never;
  let el: ReactNode;
  function Host() {
    el = TypeSafeRow({ client, h, hs: {}, setHost: async (p) => void patches.push(p), open: true, toggle() {} });
    return <text>typesafe</text>;
  }
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () =>
    act(async () => {
      await Bun.sleep(30);
      await r.renderOnce();
    });
  const find = (f: (e: any) => boolean) => all(el).find(f)!;
  await settle();
  const chip = () => find((e) => e.props.id === "typesafe" && e.props.chip).props;
  expect([chip().chip, chip().model]).toEqual(["noKey", "jev-latest"]);
  await act(async () => void (await find((e) => e.props.name === TYPESAFE_KEY).props.save("sk-1", true)));
  await settle();
  expect(chip().chip).toBe("keySet");
  expect((await mock.call("local", "secret.list", {})).map((x) => x.name)).toContain(TYPESAFE_KEY);
  await act(async () => void (await find((e) => e.props.name === "typesafe-model").props.save("jev-2")));
  await act(async () => void (await find((e) => e.props.name === "typesafe-url").props.save("")));
  expect(patches).toEqual([{ typesafe: { model: "jev-2" } }, { typesafe: { url: null } }]);
  r.renderer.destroy();
});
