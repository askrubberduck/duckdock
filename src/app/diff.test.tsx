import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { useDiff } from "./diff.tsx";

// A branch switch alone asks again: the shown diff's at names the old branch, so revert stays hidden until then.
test("useDiff: a branch change fetches the diff again", async () => {
  const asked: unknown[] = [];
  const client = { call: async (_h: string, _m: string, p: unknown) => (asked.push(p), { patch: "", stat: [] }) } as never;
  let setBranch = (_: string) => {};
  function Page() {
    const [branch, set] = useState("a");
    setBranch = set;
    useDiff(client, "box", "w1", branch, undefined, undefined, undefined, "0", () => {});
    return <text>page</text>;
  }
  const s = await testRender(<Page />, { width: 20, height: 2 });
  await act(async () => { await s.renderOnce(); await Bun.sleep(0); });
  expect(asked).toEqual([{ id: "w1" }]);
  await act(async () => { setBranch("b"); await s.renderOnce(); await Bun.sleep(0); });
  expect(asked).toEqual([{ id: "w1" }, { id: "w1" }]);
  s.renderer.destroy();
});
