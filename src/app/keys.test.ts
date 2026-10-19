import { expect, test } from "bun:test";
import { approvalKey, imeKey, isMod, termLine } from "./keys.ts";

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

test("Enter in a terminal's line field sends the text and a carriage return; IME, modifiers, other keys send nothing", () => {
  const e = (key: string, m: Partial<{ shiftKey: boolean; isComposing: boolean; metaKey: boolean; keyCode: number }> = {}) => ({ ...k(key), shiftKey: false, isComposing: false, keyCode: 13, ...m });
  expect(termLine(e("Enter"), "ABC-123#xyz")).toBe("ABC-123#xyz\r");
  expect(termLine(e("Enter"), "")).toBe("\r"); // a bare Enter answers "press Enter to continue"
  expect(termLine(e("Enter", { isComposing: true }), "x")).toBeNull();
  expect(termLine(e("Enter", { keyCode: 229 }), "日本語")).toBeNull(); // WebKit's IME-confirming Enter
  expect(termLine(e("Enter", { shiftKey: true }), "x")).toBeNull();
  expect(termLine(e("Enter", { metaKey: true }), "x")).toBeNull();
  expect(termLine(e("a"), "x")).toBeNull();
});

test("a key is the IME's while composing, or with WebKit's keyCode 229 after composition ends", () => {
  expect(imeKey({ isComposing: true, keyCode: 27 })).toBe(true);
  expect(imeKey({ isComposing: false, keyCode: 229 })).toBe(true);
  expect(imeKey({ isComposing: false, keyCode: 27 })).toBe(false);
});
