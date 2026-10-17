import { expect, test } from "bun:test";
import { setLang } from "../i18n/index.ts";
import type { Session } from "../protocol.ts";
import { ctxLevel, ctxPct, lastLines, runningTasks, span, taskList, tokens } from "./store.ts";

test("context ring: warn from 80%, err from 95%; percent capped at 100", () => {
  expect([0, 79, 80, 94, 95, 100].map(ctxLevel)).toEqual(["", "", "warn", "warn", "err", "err"]);
  expect(ctxPct({ used: 693_000, window: 1_000_000 })).toBe(69);
  expect(ctxPct({ used: 250_000, window: 200_000 })).toBe(100);
});

test("token counts and durations read short", () => {
  expect([999, 693_000, 1_000_000, 1_050_000].map(tokens)).toEqual(["999", "693k", "1M", "1.1M"]);
  expect([0, 37 * 60e3, 226 * 60e3, 180 * 60e3, (2 * 24 + 4) * 3600e3, -5].map(span)).toEqual(["0m", "37m", "3h46m", "3h", "2d4h", "0m"]);
  setLang("ru");
  expect(span(226 * 60e3)).toBe("3ч46м");
  setLang("en");
});

test("background tasks: running count (none from older hostds), running listed first, output's last lines", () => {
  const task = (id: string, status: "running" | "completed", startedAt: number) => ({ id, kind: "bash" as const, description: id, status, startedAt });
  const s = { tasks: [task("a", "completed", 3), task("b", "running", 1), task("c", "running", 2)] } as Session;
  expect(runningTasks(s)).toBe(2);
  expect(runningTasks({} as Session)).toBe(0);
  expect(taskList(s).map((x) => x.id)).toEqual(["c", "b", "a"]);
  expect(lastLines("\x1b[31m1\x1b[0m\n2\n3\n\n", 2)).toBe("2\n3");
});
