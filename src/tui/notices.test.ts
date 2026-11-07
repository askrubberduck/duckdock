import { expect, test } from "bun:test";
import { notify, state, type Notice } from "../client/store.ts";
import { dismissShown, label, shown, take } from "./notices.ts";

const n = (id: number, text: string, level: Notice["level"], count = 1): Notice => ({ id, text, level, ts: 0, count });

test("the newest error shows, older ones count as replaced; else the newest info; +N counts the other live ones", () => {
  const e1 = n(1, "first", "error"),
    e2 = n(2, "second", "error"),
    i = n(3, "archived", "info"),
    ok = n(4, "done", "ok");
  expect(shown([e1, i, e2, ok])).toEqual({ n: e2, more: 2 });
  expect(shown([i, ok])).toEqual({ n: ok, more: 1 });
  expect(shown([])).toEqual({ n: undefined, more: 0 });
  expect([label(e1), label(n(5, "host down", "error", 3)), label(ok)]).toEqual(["✕ first", "✕ host down ×3", "done"]);
});

test("store notices are logged once each, and esc dismisses every error but leaves infos", () => {
  const log: string[] = [];
  notify("✕ first");
  take((s) => log.push(s));
  notify("✕ first"); // counts up the same notice
  notify("info");
  take((s) => log.push(s));
  take((s) => log.push(s));
  expect(log).toEqual(["✕ first", "info"]);
  expect(label(shown(state.notices).n!)).toBe("✕ first ×2");
  expect(dismissShown()).toBe(true);
  expect(dismissShown()).toBe(false);
  expect(shown(state.notices).n?.text).toBe("info");
});
