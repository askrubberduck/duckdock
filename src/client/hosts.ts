// `duckdock host add|rm|ls`: ssh aliases in ~/.config/duckdock/hosts, one per line. "local" is implicit. Hosts set up in
// the app have their Host block in duckdock's own ssh_config (deploy.ts ssh() passes it with -F).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { aliasOf, blockError, DEFAULT_BIN, ERRORS, extra, kv, validAlias } from "./sshconfig.ts";

export { validAlias };
export const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "duckdock"); // this machine's client config
const FILE = join(CONFIG, "hosts");
export const SSH_CONFIG = join(CONFIG, "ssh_config");

export const readHosts = () =>
  existsSync(FILE) ? readFileSync(FILE, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && l !== "local") : [];

const save = (hosts: string[]) => {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, hosts.map((h) => h + "\n").join(""));
};

// ~/.ssh/config's Host names the Add host dialog offers: no patterns (* ? !), Match blocks and Include not followed.
export const sshAliases = (config: string) => [...new Set(config.split("\n").flatMap((l) => /^\s*host(?:\s*=\s*|\s+)(.+)$/i.exec(l)?.[1]!.trim().split(/\s+/) ?? []))]
  .filter((a) => !/[*?!]/.test(a) && validAlias(a));
export const readSshAliases = () => {
  try { return sshAliases(readFileSync(join(homedir(), ".ssh", "config"), "utf8")); } catch { return []; }
};
export const addAlias = (alias: string) => {
  const hosts = readHosts();
  if (!hosts.includes(alias)) save([...hosts, alias]);
};
export const removeAlias = (alias: string) => {
  const hosts = readHosts();
  if (!hosts.includes(alias)) throw new Error(`${alias} is not in ${FILE}`);
  save(hosts.filter((h) => h !== alias));
};

// duckdock's ssh_config: its blocks first, then the user's config. ssh keeps the first value it finds, so a block here
// wins and every other alias still resolves. The Includes sit under Match all: after a Host line they would apply to
// that host alone. With -F ssh skips the system file, hence its Include.
const HEAD = "# duckdock's own Host blocks (Settings › host › Connection), then your ssh config. Edited by duckdock.";
const TAIL = "Match all\nInclude ~/.ssh/config\nInclude /etc/ssh/ssh_config\n";
// Alias -> its block's text, in file order. Before the first Host: the head; from a Match line on: the tail (both rewritten).
export function blocks(text: string) {
  const out = new Map<string, string[]>();
  let cur: string[] | null = null;
  for (const l of text.split("\n")) {
    const k = kv(l)?.key;
    if (k === "match") break;
    if (k === "host") out.set(aliasOf(l), (cur = []));
    cur?.push(l);
  }
  return new Map([...out].map(([a, ls]) => [a, ls.join("\n").trimEnd()]));
}
export const ownFile = (b: Map<string, string>) => [HEAD, ...b.values(), TAIL].join("\n\n");
export const readOwn = () => (existsSync(SSH_CONFIG) ? blocks(readFileSync(SSH_CONFIG, "utf8")) : new Map<string, string>());
// The file with alias's block replaced by raw (null: removed); a new one goes last.
export function withBlock(alias: string, raw: string | null) {
  const b = readOwn();
  if (raw === null) b.delete(alias);
  else {
    const e = blockError(raw);
    if (e) throw new Error(`line ${e.line}: ${e.key ? `${e.key} ` : ""}${ERRORS[e.code]}`);
    if (aliasOf(raw) !== alias) throw new Error(`the block is for ${aliasOf(raw)}, not ${alias}`);
    b.set(alias, raw.trimEnd());
  }
  return ownFile(b);
}
// Whole or not at all: a reader (every ssh duckdock runs) never sees half a file.
export function writeOwn(text: string) {
  mkdirSync(CONFIG, { recursive: true });
  const tmp = `${SSH_CONFIG}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, SSH_CONFIG);
}
// Edits of duckdock's ssh_config one at a time, each reading the file afresh: a save checks with ssh for seconds, and
// two at once would each write back the file it read before the other's block
// (ponytail: this process only; a `duckdock host rm` meanwhile still races, a lock file if that ever matters).
let editing: Promise<unknown> = Promise.resolve();
export function editOwn<T>(fn: () => T | Promise<T>): Promise<T> {
  const p = editing.then(fn);
  editing = p.catch(() => {});
  return p;
}
// alias's block put back as it was (undefined: none), unchecked: it was saved before.
export const restoreBlock = (alias: string, raw?: string) =>
  editOwn(() => {
    const b = readOwn();
    if (raw !== undefined) b.set(alias, raw);
    else if (!b.delete(alias)) return;
    writeOwn(ownFile(b));
  });
export const remoteBin = (alias: string) => extra(readOwn().get(alias) ?? "", "bin") ?? DEFAULT_BIN;

export async function main([cmd, alias]: string[]) {
  const { deploy, info } = await import("./deploy.ts"); // deploy.ts imports this module
  const hosts = readHosts();
  try {
    if (cmd === "ls") {
      console.log("local");
      for (const h of hosts) {
        const r = await info(h).then((i) => `ok ${i.version} ${i.platform}`, (e) => `unreachable: ${(e as Error).message}`);
        console.log(`${h}\t${r}`);
      }
      return;
    }
    if (!alias || !validAlias(alias) || (cmd !== "add" && cmd !== "rm")) throw new Error("usage: duckdock host add|rm <ssh-alias> | host ls");
    if (cmd === "add") {
      await deploy(alias);
      addAlias(alias);
    } else {
      removeAlias(alias);
      await restoreBlock(alias);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
