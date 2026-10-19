import { expect, test } from "bun:test";
import { VERSION } from "../protocol.ts";
import { hostSystem } from "./system.ts";

test("host.system: the machine and this hostd", async () => {
  const s = await hostSystem();
  expect(s.os).not.toBe("");
  expect(s.cpus).toBeGreaterThan(0);
  expect(s.memAvailable).toBeGreaterThan(0);
  expect(s.memAvailable).toBeLessThanOrEqual(s.memTotal);
  expect(s.load).toHaveLength(3);
  expect(s.hostd).toMatchObject({ version: VERSION, pid: process.pid });
});
