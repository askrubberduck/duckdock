import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./markdown.tsx";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

test("headings, emphasis, inline code", () => {
  const h = html("# One\n## Two\n###### Six\n\n**b** *i* ~~d~~ `x < y`");
  expect(h).toContain("<h1>One</h1>");
  expect(h).toContain("<h2>Two</h2>");
  expect(h).toContain("<h6>Six</h6>");
  expect(h).toContain("<strong>b</strong> <em>i</em> <del>d</del> <code>x &lt; y</code>");
});

test("lists: bullets, nested, ordered start, tasks", () => {
  const h = html("- a\n  - nested\n- b\n\n3. three\n4. four\n\n- [x] done\n- [ ] todo");
  expect(h).toContain("<ul><li><span>a</span><ul><li><span>nested</span></li></ul></li><li><span>b</span></li></ul>");
  expect(h).toContain('<ol start="3"><li><span>three</span></li>');
  expect(h).toMatch(/<li class="task"><input type="checkbox" disabled="" readonly="" checked=""\/><span>done<\/span><\/li>/i);
});

test("code fence → CodeBlock with lang and copy, plain before highlighting", () => {
  const h = html("```ts\nconst a = 1 < 2;\n```");
  expect(h).toContain('<div class="md-code"><header><span>ts</span>');
  expect(h).toContain('aria-label="Copy"');
  expect(h).toContain("<pre><code>const a = 1 &lt; 2;</code></pre>");
});

test("GFM table with alignment", () => {
  const h = html("| file | n |\n|---|---:|\n| a.ts | 4 |");
  expect(h).toContain('<div class="md-table"><table><thead><tr><th>file</th><th style="text-align:right">n</th></tr></thead>');
  expect(h).toContain('<tbody><tr><td>a.ts</td><td style="text-align:right">4</td></tr></tbody>');
});

test("links: only http(s) and mailto get an href; images never load", () => {
  const h = html("[ok](https://e.com/x) [mail](mailto:a@b.c) [js](javascript:alert(1)) [js2]( JAVASCRIPT:x) [d](data:text/html,x) [f](file:///etc/passwd) ![pic](https://e.com/p.png)");
  expect(h).toContain('<a href="https://e.com/x" title="https://e.com/x" rel="noreferrer">ok</a>');
  expect(h).toContain('<a href="mailto:a@b.c"');
  expect(h).not.toMatch(/href="(javascript|data|file|JAVASCRIPT)/i);
  expect(h).toContain(" js ");
  expect(h).not.toContain("<img");
  expect(h).toContain('<a href="https://e.com/p.png" title="https://e.com/p.png" rel="noreferrer">pic</a>');
});

test("raw HTML stays text", () => {
  const h = html('hi <img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n<div onclick="x()">block</div>');
  expect(h).not.toContain("<img");
  expect(h).not.toContain("<script");
  expect(h).not.toContain("<div onclick");
  expect(h).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(h).toContain("&lt;script&gt;");
  expect(h).toContain('<p class="md-raw">&lt;div onclick=&quot;x()&quot;&gt;block&lt;/div&gt;</p>');
});

test("partial input: unclosed fence is a code block, unclosed bold stays literal", () => {
  expect(html("before\n\n```py\nprint(1)\n")).toContain('<span>py</span>');
  expect(html("```py\nprint(1)\n")).toContain("<pre><code>print(1)</code></pre>");
  expect(html("**unclosed bold")).toBe('<div class="prose"><p>**unclosed bold</p></div>');
  expect(html("")).toBe('<div class="prose"></div>');
});
