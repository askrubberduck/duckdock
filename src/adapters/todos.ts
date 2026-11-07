import type { AdapterEvent, TodoItem } from "../protocol.ts";

// claude's and opencode's in_progress/completed (opencode's cancelled is no longer open), codex's inProgress.
const STATUS: Record<string, TodoItem["status"]> = {
  in_progress: "active",
  inProgress: "active",
  completed: "done",
  cancelled: "done",
};
// An agent's task list as a todos event: claude's TodoWrite and opencode's todowrite todos ({content, status,
// activeForm?}), codex's plan ({step, status}). None when it holds no list.
export const todosOf = (list: unknown): AdapterEvent[] =>
  !Array.isArray(list)
    ? []
    : [
        {
          type: "todos",
          items: list.map((x) => {
            const status = STATUS[x?.status] ?? "pending";
            return { text: String((status === "active" && x.activeForm) || x?.content || x?.step || ""), status };
          }),
        },
      ];
