import { afterEach, expect, test } from "bun:test";
import { en } from "./en.ts";
import { langOf, setLang, t, tn } from "./index.ts";
import { ru } from "./ru.ts";

afterEach(() => setLang("en"));

const vars = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

test("every key has the same placeholders in en and ru, and its plural forms", () => {
  for (const k of Object.keys(en) as (keyof typeof en)[]) {
    expect([k, vars(ru[k])]).toEqual([k, vars(en[k])]);
    const forms = en[k].split("|").length;
    if (forms > 1) expect([k, ru[k].split("|").length]).toEqual([k, 3]);
    else expect([k, ru[k].split("|").length]).toEqual([k, 1]);
  }
});

test("t interpolates; an unknown var stays visible", () => {
  expect(t("tab.shell", { id: "a1" })).toBe("shell a1");
  expect(t("settings.app.commandHint", {})).toContain("{dir}, {file}, {host}");
  setLang("ru");
  expect(t("confirm.removeHost", { name: "box" })).toBe("Удалить хост box?");
  expect(t("factory.state.filed" as never)).toBe("factory.state.filed"); // a state gone from en/ru: its key, no crash
});

test("tn picks the plural form", () => {
  expect([1, 2].map((n) => tn("count.chats", n))).toEqual(["1 chat", "2 chats"]);
  setLang("ru");
  expect([1, 3, 5, 21, 11].map((n) => tn("count.chats", n))).toEqual([
    "1 чат",
    "3 чата",
    "5 чатов",
    "21 чат",
    "11 чатов",
  ]);
});

test("langOf", () => {
  expect(["ru_RU.UTF-8", "ru", "en_US.UTF-8", "C", undefined].map(langOf)).toEqual(["ru", "ru", "en", "en", "en"]);
});
