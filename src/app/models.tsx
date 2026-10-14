/** @jsxImportSource react */
// Model and effort pickers. Listings (agent.models) are fetched on the first open per host, agent and
// project and kept until a refresh; favorites (AgentSettings.favorites) come first.
import { useEffect, useState, useSyncExternalStore } from "react";
import { changed, getVersion, subscribe } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { t } from "../i18n/index.ts";
import type { AgentKind, HostSettings, ModelInfo, Result } from "../protocol.ts";
import { Chip, MenuButton, PickList, type MenuItems, type PickItem } from "./ui/menu.tsx";
import { Icon } from "./ui/icons.tsx";
import { Dialog } from "./ui/ui.tsx";

type Listing = Result<"agent.models">;
type Call = Client["call"];
export type Fav = ModelInfo & { unavailable?: boolean };

// Favorites in their saved order (an id the listing lacks: unavailable), then the rest grouped by
// provider in listing order ("" for agents without providers).
export function groupModels(models: ModelInfo[], favorites: string[] = []): { favs: Fav[]; groups: [string, ModelInfo[]][] } {
  const by = new Map(models.map((m) => [m.id, m]));
  const favs = favorites.map((id) => by.get(id) ?? { id, name: id, efforts: [], unavailable: true });
  const groups = new Map<string, ModelInfo[]>();
  for (const m of models) if (!favorites.includes(m.id)) groups.set(m.provider ?? "", [...(groups.get(m.provider ?? "") ?? []), m]);
  return { favs, groups: [...groups] };
}

const listings = new Map<string, Listing | null>(); // null: in flight
const keyOf = (host: string, agent: AgentKind, project?: string) => `${host}\0${agent}\0${project ?? ""}`;
export const peek = (host: string, agent: AgentKind, project?: string) => listings.get(keyOf(host, agent, project));
// Starts the listing unless it is cached or in flight; refresh drops every cached project of that agent.
export function load(call: Call, host: string, agent: AgentKind, project?: string, refresh = false) {
  const k = keyOf(host, agent, project);
  if (refresh) for (const x of listings.keys()) if (x.startsWith(keyOf(host, agent, ""))) listings.delete(x);
  if (listings.has(k)) return;
  listings.set(k, null);
  queueMicrotask(changed); // may run from a render (a menu building its items)
  call(host, "agent.models", { agent, ...(project && { project }), ...(refresh && { refresh }) })
    .catch((e): Listing => ({ models: [], error: String(e?.message ?? e), fetchedAt: Date.now() }))
    .then((r) => (listings.set(k, r), changed()));
}

// The set() for a model pick: an effort the model that will run (the default for "") lacks is dropped.
export function modelPatch(models: ModelInfo[] | undefined, id: string, def: string | undefined, effort: string): { model: string; effort?: string } {
  const m = models?.find((x) => x.id === (id || def));
  return effort && m && !m.efforts.includes(effort) ? { model: id, effort: "" } : { model: id };
}

const nameOf = (l: Listing | null | undefined, id: string) => l?.models.find((m) => m.id === id)?.name ?? id;
// What "default" runs: the settings' model, else the agent's own default from the listing.
const defaultOf = (l: Listing | null | undefined, set?: string) => set ?? l?.models.find((m) => m.isDefault)?.id;

// Pick list over a listing: favorites, then providers; a typed id that is not listed can be used as is.
// star: show ★ toggles (settings).
export function ModelPicker({ list, favorites, value, pick, star, close }: {
  list: Listing | null | undefined; favorites: string[]; value: string; pick: (id: string) => void; star?: (id: string) => void; close: () => void;
}) {
  const [q, setQ] = useState("");
  const { favs, groups } = groupModels(list?.models ?? [], favorites);
  const listed = !!list && !list.error;
  const row = (m: Fav, group: string): PickItem => ({
    id: m.id, label: m.name, group, keywords: m.id,
    hint: [m.name !== m.id && m.id, m.id === value && "✓"].filter(Boolean).join(" ") || undefined,
    badge: m.unavailable && listed ? t("models.unavailable") : undefined,
    glyph: star && (
      <button type="button" className={`star${favorites.includes(m.id) ? " on" : ""}`} title={t("models.star")} aria-label={t("models.star")}
        onClick={(e) => (e.stopPropagation(), star(m.id))}>{favorites.includes(m.id) ? "★" : "☆"}</button>
    ),
  });
  const items = [
    ...favs.map((m) => row(m, t("models.favorites"))),
    ...groups.flatMap(([p, ms]) => ms.map((m) => row(m, p || t("models.all")))),
  ];
  const typed = q.trim();
  if (typed && !items.some((x) => x.id === typed)) items.push({ id: typed, label: t("models.use", { id: typed }), group: t("models.custom") });
  return (
    <Dialog className="picker" onClose={close} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), close())}>
      <PickList items={items} q={q} setQ={setQ} placeholder={t("models.search")} onPick={(x) => (close(), pick(x.id))}
        empty={list === null ? t("common.loading") : list?.error ?? undefined} />
    </Dialog>
  );
}

// Model + Effort chips. model/effort "": the default (nothing sent); the label names what it resolves
// to. A model change drops an effort the new model does not take. note: the model chip's tooltip.
export function ModelChips({ call, host, agent, project, hs, model, effort, set, note }: {
  call: Call; host: string; agent: AgentKind; project?: string; hs: HostSettings | null; model: string; effort: string;
  set: (p: { model?: string; effort?: string }) => void; note?: string;
}) {
  useSyncExternalStore(subscribe, getVersion);
  const [all, setAll] = useState(false);
  const list = peek(host, agent, project);
  const ag = hs?.agents?.[agent] ?? {};
  const favorites = ag.favorites ?? [];
  const def = defaultOf(list, ag.model);
  const chosen = list?.models.find((m) => m.id === (model || def));
  // a set model needs the listing for its name and efforts; loaded once (cached)
  useEffect(() => void (model && load(call, host, agent, project)), [model, host, agent, project]);
  const pickModel = (id: string) => set(modelPatch(list?.models, id, def, effort));
  const items = (): MenuItems => {
    load(call, host, agent, project);
    const extra = model && !favorites.includes(model) ? [model] : [];
    return [
      { label: def ? t("models.defaultIs", { name: nameOf(list, def) }) : t("common.default"), checked: !model, act: () => pickModel("") },
      ...[...favorites, ...extra].map((id) => ({ label: nameOf(list, id), hint: list?.models.some((m) => m.id === id) || !list || list.error ? undefined : t("models.unavailable"), checked: id === model, act: () => pickModel(id) })),
      null,
      list === null ? { label: t("common.loading"), disabled: true } : list?.error ? { label: list.error, disabled: true } : { label: t("models.allMenu"), act: () => setAll(true) },
    ];
  };
  const efforts = chosen?.efforts ?? [];
  const defEffort = ag.effort ?? chosen?.defaultEffort;
  return (
    <>
      <MenuButton className="chip" title={note ?? t("models.model")} items={items}>
        <span className="dim">{t("models.model")}</span><span className="chip-val">{model ? nameOf(list, model) : def ? t("models.defaultIs", { name: nameOf(list, def) }) : t("common.default")}</span><Icon name="chevronDown" size={12} />
      </MenuButton>
      {(efforts.length > 0 || effort) && (
        <Chip prefix={t("models.effort")} title={t("models.effort")} value={effort} onChange={(v) => set({ effort: v })}
          options={[{ value: "", label: defEffort ? t("models.defaultIs", { name: defEffort }) : t("common.default") }, ...[...new Set([...efforts, ...(effort ? [effort] : [])])].map((e) => ({ value: e, label: e }))]} />
      )}
      {all && <ModelPicker list={list} favorites={favorites} value={model} pick={pickModel} close={() => setAll(false)} />}
    </>
  );
}
