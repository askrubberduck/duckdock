import { beforeEach, expect, test } from "bun:test";
import { keyId, resetAccounts, resolveAccount } from "./accounts.ts";

beforeEach(resetAccounts);

const jwt = (o: object) => `x.${Buffer.from(JSON.stringify(o)).toString("base64url")}.y`;

test("an API key becomes a hash, never the key", async () => {
  const a = await resolveAccount("claude", { ANTHROPIC_API_KEY: "sk-ant-secret" });
  expect(a).toEqual({ id: keyId("sk-ant-secret"), agent: "claude", kind: "apiKey", label: "anthropic" });
  expect(JSON.stringify(a)).not.toContain("secret");
  expect(keyId("sk-ant-secret")).toMatch(/^key:[0-9a-f]{8}$/);
});

test("claude subscription: the login's email; two config dirs, two accounts", async () => {
  const status = async (env: Record<string, string | undefined>) => ({
    loggedIn: true,
    authMethod: "claude.ai",
    subscriptionType: "max",
    email: env.CLAUDE_CONFIG_DIR === "/a" ? "a@x" : "b@x",
  });
  const a = await resolveAccount("claude", { CLAUDE_CONFIG_DIR: "/a" }, { claudeStatus: status });
  const b = await resolveAccount("claude", { CLAUDE_CONFIG_DIR: "/b" }, { claudeStatus: status });
  expect([a.id, b.id, a.kind, a.label]).toEqual(["a@x", "b@x", "subscription", "max"]);
});

test("the default config dir is the var unset (claude's keychain login), another one is passed", async () => {
  const seen: (string | undefined)[] = [];
  const status = async (env: Record<string, string | undefined>) => (
    seen.push(env.CLAUDE_CONFIG_DIR),
    { loggedIn: true, authMethod: "claude.ai", email: "a@x" }
  );
  await resolveAccount("claude", { HOME: "/h", CLAUDE_CONFIG_DIR: "/h/projects/../.claude" }, { claudeStatus: status });
  await resolveAccount("claude", { HOME: "/h", CLAUDE_CONFIG_DIR: "/h/.claude-work" }, { claudeStatus: status });
  expect(seen).toEqual([undefined, "/h/.claude-work"]);
});

test("claude console login is other; same env is resolved once", async () => {
  let n = 0;
  const status = async () => (n++, { loggedIn: true, authMethod: "console", orgName: "Acme" });
  const a = await resolveAccount("claude", {}, { claudeStatus: status });
  await resolveAccount("claude", {}, { claudeStatus: status });
  expect(a).toEqual({ id: "console:Acme", agent: "claude", kind: "other" });
  expect(n).toBe(1);
});

test("claude status is re-read after the TTL; unknown is never cached", async () => {
  let email = "a@x";
  let t = 0;
  const status = async () => ({ loggedIn: true, authMethod: "claude.ai", email });
  const o = { claudeStatus: status, now: () => t };
  expect((await resolveAccount("claude", {}, o)).id).toBe("a@x");
  email = "b@x";
  expect((await resolveAccount("claude", {}, o)).id).toBe("a@x");
  t = 61_000;
  expect((await resolveAccount("claude", {}, o)).id).toBe("b@x");
  let ok = false;
  const flaky = async () => (ok ? { loggedIn: true, authMethod: "claude.ai", email: "c@x" } : null);
  expect((await resolveAccount("claude", { X: "1" }, { claudeStatus: flaky })).id).toBe("unknown");
  ok = true;
  expect((await resolveAccount("claude", { X: "1" }, { claudeStatus: flaky })).id).toBe("c@x");
});

test("codex: account_id from auth.json, email from its id_token", async () => {
  const file = JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: { account_id: "acc-1", id_token: jwt({ email: "me@x" }) },
  });
  const a = await resolveAccount(
    "codex",
    { CODEX_HOME: "/c" },
    { readFile: (p) => (p === "/c/auth.json" ? file : null) },
  );
  expect(a).toEqual({ id: "acc-1", agent: "codex", kind: "subscription", email: "me@x", label: "chatgpt" });
});

test("codex: a key in auth.json is hashed", async () => {
  const a = await resolveAccount(
    "codex",
    { CODEX_HOME: "/c" },
    { readFile: () => JSON.stringify({ OPENAI_API_KEY: "sk-codex-secret" }) },
  );
  expect(a).toEqual({ id: keyId("sk-codex-secret"), agent: "codex", kind: "apiKey", label: "openai" });
});

test("opencode: an OpenRouter key is hashed", async () => {
  const a = await resolveAccount("opencode", { OPENROUTER_API_KEY: "or-secret" });
  expect(a).toEqual({ id: keyId("or-secret"), agent: "opencode", kind: "apiKey", label: "openrouter" });
});

test("nothing readable: unknown", async () => {
  expect((await resolveAccount("antigravity", {})).id).toBe("unknown");
  expect((await resolveAccount("codex", {}, { readFile: () => null })).id).toBe("unknown");
});
