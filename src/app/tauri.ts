// The desktop shell (Tauri); absent in a browser (dev), where its calls do nothing.
import { notify } from "../client/store.ts";
import { t } from "../i18n/index.ts";

const g = globalThis as {
  __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
  location?: { protocol: string };
};
export const tauri = g.__TAURI_INTERNALS__;
// Served by serve --remote to a paired device (https over the tailnet); the webview and dev pages are not. Read at
// render time (a live binding): phone.test renders the remote surface by asRemote.
export let isRemote = !tauri && g.location?.protocol === "https:";
export const asRemote = (on: boolean) => void (isRemote = on);
// A shell call whose failure nobody needs to hear of: a desktop notification, the Dock badge.
export const invoke = (cmd: string, args: unknown) => void tauri?.invoke(cmd, args).catch(() => {});

export async function endpoint(): Promise<{ port: number; token: string }> {
  if (tauri) {
    const r = await tauri.invoke("endpoint");
    return typeof r === "string" ? JSON.parse(r) : (r as { port: number; token: string });
  }
  const q = new URLSearchParams(location.search); // dev: http://localhost:5199/?port=&token=
  return { port: Number(q.get("port")), token: q.get("token") ?? "" };
}

// The toast names what was copied when it fits on a line (a path, an id), not a whole message.
export const copy = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => void notify(/^[^\n]{1,80}$/.test(text) ? t("toast.copied", { text }) : t("chat.copied"), "ok"),
    (e) => void notify(String(e?.message ?? e), "error"),
  );
