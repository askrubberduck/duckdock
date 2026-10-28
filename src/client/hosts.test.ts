import { expect, test } from "bun:test";
import { sshAliases } from "./hosts.ts";

test("sshAliases: Host names without patterns, once each", () => {
  const config = `Include ~/.ssh/extra
Host devbox gpu-*
  HostName 10.0.0.2
host=box2
# Host commented
Host *
Match host x
  Host inner
Host !bad devbox -opt local`;
  expect(sshAliases(config)).toEqual(["devbox", "box2", "inner"]);
});
