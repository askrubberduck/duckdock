import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownHome, stopHostd } from "../test-hostd.ts";

// An agent's home-dir override in its env (Settings › Agents › proxy & paths) is where its chats keep their login:
// host.status asks each CLI's status with it too, and names the config file in it. Real hostd start, with
// stand-ins on the login shell's PATH that report the home dir they were given.
test("host.status: sign-in and config file follow the agent's home-dir override", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-homeauth-"));
  const bin = join(dir, "bin"), home = ownHome(join(dir, "home")), sh = join(dir, "loginsh");
  mkdirSync(bin);
  const stand = {
    claude: `case "$1" in --version) echo "2.1.0 (Claude Code)";; *) echo "{\\"loggedIn\\":true,\\"authMethod\\":\\"claude.ai\\",\\"email\\":\\"\${CLAUDE_CONFIG_DIR:-none}\\",\\"configDirectory\\":\\"\${CLAUDE_CONFIG_DIR:-/default}\\"}";; esac`,
    codex: `case "$1" in --version) echo "codex-cli 0.50.0";; *) echo "Logged in at \${CODEX_HOME:-none}";; esac`,
    opencode: `case "$1" in --version) echo "opencode v2.0.32";; *) echo "[{\\"id\\":\\"x\\",\\"name\\":\\"\${OPENCODE_CONFIG_DIR:-none}\\",\\"connections\\":[{\\"type\\":\\"oauth\\"}]}]";; esac`,
  };
  for (const [name, body] of Object.entries(stand)) (writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`), chmodSync(join(bin, name), 0o755));
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`);
  chmodSync(sh, 0o755);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "hostd", "--bridge"], {
    env: { HOME: process.env.HOME, DUCKDOCK_HOME: home, PATH: "/usr/bin:/bin", SHELL: sh },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  const reader = p.stdout.getReader();
  let buf = "";
  const ask = async (id: number, method: string, params: unknown) => {
    p.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    p.stdin.flush();
    for (;;) {
      const line = buf.split("\n").find((l) => l.includes(`"id":${id}`));
      if (line) return JSON.parse(line).result;
      buf += new TextDecoder().decode((await reader.read()).value);
    }
  };
  try {
    expect((await ask(1, "host.status", {})).agents.codex.detail).toBe("Logged in at none");
    await ask(2, "settings.setHost", { patch: { agents: {
      claude: { env: { CLAUDE_CONFIG_DIR: "/alt/claude" } }, codex: { env: { CODEX_HOME: "/alt/codex" } }, opencode: { env: { OPENCODE_CONFIG_DIR: "/alt/oc" } },
    } } });
    const st = await ask(3, "host.status", { refresh: true });
    expect(st.agents.claude).toMatchObject({ auth: "ok", configFile: "/alt/claude/settings.json" });
    expect(st.agents.claude.info).toContainEqual(["email", "/alt/claude"]);
    expect(st.agents.codex).toMatchObject({ auth: "ok", detail: "Logged in at /alt/codex", configFile: "/alt/codex/config.toml" });
    expect(st.agents.opencode).toMatchObject({ auth: "ok", detail: "/alt/oc", configFile: "/alt/oc/opencode.json" });
  } finally {
    p.stdin.write('{"id":9,"method":"host.shutdown","params":{"force":true}}\n');
    p.stdin.end();
    await p.exited;
    await Bun.sleep(300);
    await stopHostd(home);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
