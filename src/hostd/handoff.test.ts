import { expect, test } from "bun:test";
import { transcript } from "./handoff.ts";

test("a delivered message is labelled relayed, not the user's; the message events themselves are left out", () => {
  const t = transcript([
    { type: "user", text: "hi" },
    { type: "message", id: "m1", from: "s2", fromTitle: "Usage", workspace: "w", text: "add a column" },
    { type: "user", text: "framed", relay: "m1" },
    { type: "message_resolved", id: "m1", delivered: true },
  ]);
  expect(t).toContain("USER: hi");
  expect(t).toContain("RELAYED FROM ANOTHER CHAT (not the user): framed");
  expect(t).not.toContain("USER: framed");
  expect(t).not.toContain("add a column");
});
