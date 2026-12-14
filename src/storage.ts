import type { GameData, LureId, PlayerState } from "./types";

const KEY = "reelbugfisher:v1";

export function defaultState(data: GameData): PlayerState {
  const ownedLures = Object.fromEntries(
    data.lures.map((l) => [l.id, l.defaultOwned]),
  ) as Record<LureId, boolean>;
  const ownedTools = Object.fromEntries(
    data.tools.map((t) => [t.id, false]),
  ) as Record<string, boolean>;
  const caught = Object.fromEntries(
    Object.values(data.items)
      .filter((i) => i.kind === "reelbug")
      .map((i) => [i.id, false]),
  ) as Record<string, boolean>;
  return { ownedLures, ownedTools, caught };
}

export function loadState(data: GameData): PlayerState {
  const base = defaultState(data);
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<PlayerState>;
    return {
      ownedLures: { ...base.ownedLures, ...parsed.ownedLures },
      ownedTools: { ...base.ownedTools, ...parsed.ownedTools },
      caught: { ...base.caught, ...parsed.caught },
    };
  } catch {
    return base;
  }
}

export function saveState(state: PlayerState) {
  localStorage.setItem(KEY, JSON.stringify(state));
}
