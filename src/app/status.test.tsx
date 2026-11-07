import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { useStatus } from "./settings.tsx";

// The settings pages' host.status: cached gh when a page opens, refresh only on the user's Refresh. The hook is
// renderer-agnostic; OpenTUI's test renderer runs its effects.
test("useStatus: a page load asks host.status plainly, Refresh asks with refresh", async () => {
  const asked: unknown[] = [];
  const client = {
    call: async (_h: string, _m: string, p: unknown) => (asked.push(p), { tools: {}, agents: {} }),
  } as never;
  let refresh = () => Promise.resolve() as Promise<unknown>;
  function Page() {
    const [, , r] = useStatus(client, "box", true);
    refresh = r;
    return <text>page</text>;
  }
  const s = await testRender(<Page />, { width: 20, height: 2 });
  await act(async () => {
    await s.renderOnce();
  });
  expect(asked).toEqual([{}]);
  await act(async () => {
    await refresh();
  });
  expect(asked).toEqual([{}, { refresh: true }]);
  await act(async () => {
    await s.renderOnce();
  });
  expect(asked).toEqual([{}, { refresh: true }]); // a re-render reloads nothing
  s.renderer.destroy();
});
