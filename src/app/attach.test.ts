import { expect, test } from "bun:test";
import { type Att, attsDrop, attsPut } from "./attach.tsx";

test("pending attachments are per chat: adding, removing and sending in one leaves the others alone", () => {
  const img = (name: string): Att => ({ mime: "image/png", data: "", name, bytes: 1, url: "" });
  let m = attsPut(new Map(), "h/a", [img("1"), img("2")]);
  m = attsPut(m, "h/b", [img("3")]);
  m = attsPut(m, "h/a", [img("4"), img("5"), img("6")]); // capped at MAX_IMAGES
  expect(m.get("h/a")!.map((x) => x.name)).toEqual(["1", "2", "4", "5"]);
  m = attsDrop(m, "h/a", 0);
  expect(m.get("h/a")!.map((x) => x.name)).toEqual(["2", "4", "5"]);
  m = attsDrop(m, "h/a"); // sent
  expect(m.has("h/a")).toBe(false);
  expect(m.get("h/b")!.map((x) => x.name)).toEqual(["3"]);
});
