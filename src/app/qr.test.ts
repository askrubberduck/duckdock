import { expect, test } from "bun:test";
import { qr } from "./qr.ts";

const rows = (m: boolean[][]) => m.map((r) => r.map((b) => (b ? 1 : 0)).join(""));

test("qr: a known code module for module, the version by length, none past version 6", () => {
  // "A" as zxing-cpp decodes it (version 1, level L, mask 0).
  expect(rows(qr("A")!)).toEqual([
    "111111100101101111111", "100000100111001000001", "101110101101101011101", "101110100101001011101", "101110100010101011101",
    "100000100000101000001", "111111101010101111111", "000000001101100000000", "111011111111011000100", "101100001000001000110",
    "010111100110100010001", "010110001100001000100", "001101101000101010101", "000000001001010101010", "111111101011011101111",
    "100000101111110111000", "101110101101011101101", "101110100110001000110", "101110101100100010001", "100000101000001000110",
    "111111101110101010111",
  ]);
  // Byte capacities at L: 17, 32, 53, 78, 106, 134.
  expect([17, 18, 78, 79, 134].map((n) => qr("x".repeat(n))!.length)).toEqual([21, 25, 33, 37, 41]);
  expect(qr("x".repeat(135))).toBeUndefined();
  expect(qr("https://vladimirs-macbook-air.prawn-alligator.ts.net/#pair=KX7PM3QD")!.length).toBe(33); // version 4
});
