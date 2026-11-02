import { expect, test } from "bun:test";
import { wilson } from "./stats.ts";

test("wilson: known 95% intervals", () => {
  const r = (k: number, n: number) => wilson(k, n).map((x) => Math.round(x * 1000) / 1000);
  expect(r(8, 10)).toEqual([0.49, 0.943]);
  expect(r(0, 10)).toEqual([0, 0.278]);
  expect(r(10, 10)).toEqual([0.722, 1]);
  expect(r(50, 100)).toEqual([0.404, 0.596]);
  expect(wilson(0, 0)).toEqual([0, 1]);
});
