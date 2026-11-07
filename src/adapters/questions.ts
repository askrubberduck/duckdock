// MCP form elicitations (claude's and codex's) as questions: one per property of the requested schema, in its order.
import type { Question } from "../protocol.ts";

type Prop = {
  type?: string;
  title?: string;
  description?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title?: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title?: string }[] };
};
const propsOf = (schema: unknown) =>
  Object.entries(((schema as { properties?: Record<string, Prop> } | null)?.properties ?? {}) as Record<string, Prop>);

// A property's choices as [label, value]; none: typed.
function choices(p: Prop): [string, unknown][] | null {
  const e = p.type === "array" ? p.items : p;
  if (e?.enum) return e.enum.map((v, i) => [(e === p && p.enumNames?.[i]) || v, v]);
  const one = e === p ? p.oneOf : p.items?.anyOf;
  if (one) return one.map((o) => [o.title ?? o.const, o.const]);
  if (p.type === "boolean")
    return [
      ["Yes", true],
      ["No", false],
    ];
  return null;
}

// message: the elicitation's own words, before the first question's. No properties: one question to accept with.
export function schemaQuestions(schema: unknown, message: string): Question[] {
  const qs = propsOf(schema).map(([k, p]): Question => {
    const c = choices(p);
    return {
      ...(p.title && { header: p.title }),
      text: p.description ?? p.title ?? k,
      options: (c ?? []).map(([label]) => ({ label })),
      ...(p.type === "array" && { multi: true }),
      ...(!c && { custom: true }),
    };
  });
  if (!qs.length) return [{ text: message, options: [{ label: "Accept" }] }];
  qs[0]!.text = message ? `${message}\n\n${qs[0]!.text}` : qs[0]!.text;
  return qs;
}

// The answers (schemaQuestions' order) as the form's content; an unanswered property is left out.
export function schemaContent(schema: unknown, answers: string[][]): Record<string, unknown> {
  return Object.fromEntries(
    propsOf(schema).flatMap(([k, p], i) => {
      const a = answers[i] ?? [];
      if (!a.length) return [];
      const c = choices(p),
        value = (s: string) =>
          c ? (c.find(([l]) => l === s)?.[1] ?? s) : p.type === "number" || p.type === "integer" ? Number(s) : s;
      return [[k, p.type === "array" ? a.map(value) : value(a[0]!)]];
    }),
  );
}
