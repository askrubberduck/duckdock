/** @jsxImportSource react */
// Agent markdown → React, from marked's lexer tokens. No HTML string is ever built: raw HTML shows as
// its text, links render only for http(s)/mailto, images become links (nothing remote loads). Code
// fences are CodeBlocks, highlighted lazily by the Shiki instance @pierre/diffs already ships.
import { Lexer, type MarkedToken, type Token, type Tokens } from "marked";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { notify } from "../client/store.ts";
import { t } from "../i18n/index.ts";
import { IconButton } from "./ui/ui.tsx";

export const copy = (s: string) => navigator.clipboard.writeText(s).then(() => notify(t("chat.copied")), (e) => notify(`✕ ${e?.message ?? e}`));

// How a clicked http(s) link opens; main.tsx swaps in serve's url.open inside the desktop app.
export const links = { open: (url: string) => void window.open(url, "_blank", "noopener") };
const SAFE = /^(https?:|mailto:)/i;
const WEB = /^https?:/i;

function Link({ href, title, children }: { href: string; title?: string | null; children: ReactNode }) {
  const url = href.trim();
  if (!SAFE.test(url)) return <>{children}</>;
  return (
    <a href={url} title={title ?? url} rel="noreferrer" onClick={(e) => WEB.test(url) && (e.preventDefault(), links.open(url))}>{children}</a>
  );
}

function inline(ts: Token[] | undefined): ReactNode {
  return (ts as MarkedToken[] | undefined)?.map((x, i) => {
    const k = x as Tokens.Generic;
    switch (x.type) {
      case "text": return x.tokens ? <span key={i}>{inline(x.tokens)}</span> : x.text;
      case "escape": return x.text;
      case "strong": return <strong key={i}>{inline(x.tokens)}</strong>;
      case "em": return <em key={i}>{inline(x.tokens)}</em>;
      case "del": return <del key={i}>{inline(x.tokens)}</del>;
      case "codespan": return <code key={i}>{x.text}</code>;
      case "br": return <br key={i} />;
      case "link": return <Link key={i} href={x.href} title={x.title}>{inline(x.tokens)}</Link>;
      case "image": return <Link key={i} href={x.href} title={x.title}>{x.text || x.href}</Link>;
      case "checkbox": return <input key={i} type="checkbox" checked={x.checked} disabled readOnly />;
      case "html": return x.text;
      default: return k.tokens ? <span key={i}>{inline(k.tokens)}</span> : k.raw;
    }
  });
}

function blocks(ts: Token[]): ReactNode {
  return (ts as MarkedToken[]).map((x, i) => {
    switch (x.type) {
      case "space": case "def": return null;
      case "paragraph": return <p key={i}>{inline(x.tokens)}</p>;
      case "text": return <p key={i}>{x.tokens ? inline(x.tokens) : x.text}</p>;
      case "heading": {
        const H = `h${Math.min(6, Math.max(1, x.depth))}` as "h1";
        return <H key={i}>{inline(x.tokens)}</H>;
      }
      case "code": return <CodeBlock key={i} code={x.text} lang={x.lang?.split(/\s/)[0] ?? ""} />;
      case "blockquote": return <blockquote key={i}>{blocks(x.tokens)}</blockquote>;
      case "hr": return <hr key={i} />;
      case "html": return <p key={i} className="md-raw">{x.text}</p>;
      case "list": {
        const L = x.ordered ? "ol" : "ul";
        return (
          <L key={i} start={x.ordered && x.start !== "" && x.start !== 1 ? x.start : undefined}>
            {x.items.map((it, j) => <li key={j} className={it.task ? "task" : undefined}>{item(it)}</li>)}
          </L>
        );
      }
      case "table": return (
        <div key={i} className="md-table">
          <table>
            <thead><tr>{x.header.map((c, j) => <th key={j} style={{ textAlign: c.align ?? undefined }}>{inline(c.tokens)}</th>)}</tr></thead>
            <tbody>{x.rows.map((r, j) => <tr key={j}>{r.map((c, n) => <td key={n} style={{ textAlign: c.align ?? undefined }}>{inline(c.tokens)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      default: return <p key={i}>{(x as Token).raw}</p>;
    }
  });
}

// A tight item's text sits inline; a loose one (or one with nested blocks) keeps its paragraphs.
function item(it: Tokens.ListItem): ReactNode {
  return it.tokens.map((x, i) =>
    x.type === "checkbox" ? <input key={i} type="checkbox" checked={x.checked} disabled readOnly />
    : x.type === "text" && !it.loose ? <span key={i}>{x.tokens ? inline(x.tokens) : x.text}</span>
    : blocks([x]));
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const tokens = useMemo(() => Lexer.lex(text), [text]);
  return <div className="prose">{blocks(tokens)}</div>;
});

type Line = { content: string; htmlStyle?: Record<string, string> }[];
const MAX = { lines: 1500, bytes: 100_000 };
async function highlight(code: string, lang: string): Promise<Line[]> {
  const { getSharedHighlighter } = await import("@pierre/diffs");
  const h = await getSharedHighlighter({ themes: ["pierre-light", "pierre-dark"], langs: [lang as never] });
  // defaultColor false: each token carries --shiki-light/--shiki-dark; prose CSS picks one per scheme
  return h.codeToTokens(code, { lang: lang as never, themes: { light: "pierre-light", dark: "pierre-dark" }, defaultColor: false }).tokens;
}

// Plain at once; highlighted when the lazy chunk and the language load (skipped for no/unknown lang
// or a huge block).
export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  useEffect(() => {
    setLines(null);
    if (!lang || code.length > MAX.bytes || code.split("\n").length > MAX.lines) return;
    let live = true;
    highlight(code, lang).then((l) => live && setLines(l), () => {});
    return () => void (live = false);
  }, [code, lang]);
  return (
    <div className="md-code">
      <header>
        <span>{lang}</span>
        <IconButton icon="copy" className="reveal" label={t("chat.copy")} onClick={() => copy(code)} />
      </header>
      <pre><code>{lines ? lines.map((l, i) => <span key={i}>{l.map((s, j) => <span key={j} style={s.htmlStyle as React.CSSProperties}>{s.content}</span>)}{i < lines.length - 1 && "\n"}</span>) : code}</code></pre>
    </div>
  );
}
