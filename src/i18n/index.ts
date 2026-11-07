// UI language for the app and the TUI. Strings come from en.ts / ru.ts; the caller picks the language
// (app prefs, or the TUI's locale env) and re-renders after setLang.
import { en } from "./en.ts";
import { ru } from "./ru.ts";

export type Lang = "en" | "ru";
export type MsgKey = keyof typeof en;
type Vars = Record<string, string | number>;

const DICTS: Record<Lang, Record<MsgKey, string>> = { en, ru };
// Plural keys hold these forms, "|"-separated; counts are integers, so ru never needs "other".
const FORMS: Record<Lang, Intl.LDMLPluralRule[]> = { en: ["one", "other"], ru: ["one", "few", "many"] };

let lang: Lang = "en";
export const setLang = (l: Lang) => void (lang = l);
export const locale = () => lang; // BCP 47 tag for Intl
// "ru", "ru-RU", "ru_RU.UTF-8" → ru; anything else (or nothing) → en.
export const langOf = (tag?: string | null): Lang => (tag?.toLowerCase().startsWith("ru") ? "ru" : "en");

// {name} is replaced by vars.name; a placeholder without a var stays visible.
const fill = (s: string, vars?: Vars) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (vars && k in vars ? String(vars[k]) : m));
export const t = (k: MsgKey, vars?: Vars) => fill(DICTS[lang][k] ?? k, vars); // a key gone (a state renamed under old rows): the key, not a crash
// A factory kind's name: a built-in one's in the language, an owner's ([factory.kinds]) as named.
export const kindName = (k: string) => (DICTS[lang] as Record<string, string>)[`factory.kind.${k}`] ?? k;
// An agent option's name: a known id's in the language, else as the agent names it.
export const optionName = (o: { id: string; name: string }) =>
  (DICTS[lang] as Record<string, string>)[`models.option.${o.id}`] ?? o.name;

// Count-dependent text; {n} is the count. l: a language other than the UI's (serve --remote's push, per device).
export function tn(k: MsgKey, n: number, vars?: Vars, l = lang) {
  const forms = DICTS[l][k].split("|");
  const i = FORMS[l].indexOf(new Intl.PluralRules(l).select(n));
  return fill(forms[i < 0 ? forms.length - 1 : i] ?? forms[0]!, { ...vars, n });
}

export const usd = (x: number) =>
  new Intl.NumberFormat(lang, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(x);
