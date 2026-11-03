import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Boundary } from "./ui/ui.tsx";

// No DOM here: the boundary's two halves driven directly, as React would after a child's render throws.
test("Boundary: a child's error becomes the page's alert with Retry and Close; Retry renders the children again", () => {
  let closed = false;
  const b = new Boundary({ children: "page", close: () => (closed = true), className: "work" });
  expect(b.render()).toBe("page");
  b.state = Boundary.getDerivedStateFromError(new TypeError("i.blockedBy is undefined"));
  b.setState = (s: any) => void (b.state = s); // unmounted: setState would be a no-op
  const html = renderToStaticMarkup(b.render() as never);
  expect(html).toContain('role="alert"');
  expect(html).toContain("i.blockedBy is undefined");
  const buttons = (b.render() as any).props.children[2].props.children;
  buttons[1].props.onClick();
  expect(closed).toBe(true);
  buttons[0].props.onClick();
  expect(b.render()).toBe("page");
});
