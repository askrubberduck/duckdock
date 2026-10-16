// `duckdock host add|rm|ls`: ssh aliases in ~/.config/duckdock/hosts, one per line. "local" is implicit.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { deploy, info } from "./deploy.ts";

export const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "duckdock"); // this machine's client config
const FILE = join(CONFIG, "hosts");

export const readHosts = () =>
  existsSync(FILE) ? readFileSync(FILE, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && l !== "local") : [];

const save = (hosts: string[]) => {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, hosts.map((h) => h + "\n").join(""));
};

// Aliases end up in ssh argv: no option-looking, blank or control-char names.
export const validAlias = (a: string) => a !== "local" && /^[^-\s\p{Cc}][^\s\p{Cc}]*$/u.test(a);
export const addAlias = (alias: string) => {
  const hosts = readHosts();
  if (!hosts.includes(alias)) save([...hosts, alias]);
};
export const removeAlias = (alias: string) => {
  const hosts = readHosts();
  if (!hosts.includes(alias)) throw new Error(`${alias} is not in ${FILE}`);
  save(hosts.filter((h) => h !== alias));
};

export async function main([cmd, alias]: string[]) {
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
    } else removeAlias(alias);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
