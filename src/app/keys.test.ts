import { expect, test } from "bun:test";
import { approvalKey, isMod } from "./keys.ts";

const k = (key: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, ...m });

test("y/n/a answer an approval only outside text fields and unmodified; a only with a named scope", () => {
  expect(approvalKey(k("y"), false, false)).toBe("allow");
  expect(approvalKey(k("n"), false, false)).toBe("deny");
  expect(approvalKey(k("a"), false, true)).toBe("askAlways");
  expect(approvalKey(k("a"), false, false)).toBeNull();
  for (const key of ["y", "n", "a"]) expect(approvalKey(k(key), true, true)).toBeNull(); // composer or any field
  expect(approvalKey(k("y", { ctrlKey: true }), false, true)).toBeNull();
  expect(approvalKey(k("y", { metaKey: true }), false, true)).toBeNull();
  expect(approvalKey(k("x"), false, true)).toBeNull();
});

test("on a Mac only ⌘ is the shortcut modifier; elsewhere Ctrl outside a terminal", () => {
  expect(isMod(k("k", { ctrlKey: true }), true, false)).toBe(false); // emacs ctrl+k stays in the text
  expect(isMod(k("k", { metaKey: true }), true, true)).toBe(true);
  expect(isMod(k("k", { ctrlKey: true }), false, false)).toBe(true);
  expect(isMod(k("k", { ctrlKey: true }), false, true)).toBe(false);
});
