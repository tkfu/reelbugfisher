import poolInstances from "./pool-instances.json";
import spotPins from "./spot-pins.json";
import type { Drop, GameData, Location, LureId, PlayerState, SpotHit } from "./types";

/** Pool ids that have at least one castable surface-water/lava instance in-game. */
const FISHABLE_POOLS = new Set(
  Object.keys(
    (poolInstances as { pools: Record<string, unknown> }).pools,
  ),
);

/** Pools that appear as pins on the map. */
const MAPPED_POOLS = new Set(
  ((spotPins as { spots?: { pool: string }[] }).spots ?? []).map((s) => s.pool),
);

/**
 * True when the location is a real cast site on the map
 * (has pool instances and a placed pin).
 */
export function isFishableLocation(loc: Location): boolean {
  return FISHABLE_POOLS.has(loc.id) && MAPPED_POOLS.has(loc.id);
}

/** Lures the player can actually cast with for a given body. */
export function usableLures(
  body: "water" | "lava",
  owned: Record<LureId, boolean>,
): LureId[] {
  const ownedIds = (Object.keys(owned) as LureId[]).filter((id) => owned[id]);
  if (body === "lava") {
    // Lava lure is required to cast in lava; Basic/Lifeblood fail there.
    return ownedIds.filter((id) => id === "Lava");
  }
  // Water: Lava lure fails in water.
  return ownedIds.filter((id) => id !== "Lava");
}

export function tablesEqual(a?: Drop[] | null, b?: Drop[] | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  const key = (t: Drop[]) =>
    [...t]
      .map((d) => `${d.id}:${d.pct}`)
      .sort()
      .join("|");
  return key(a) === key(b);
}

/** False when Lifeblood matches Basic — no separate table to show. */
export function lureTableDistinct(loc: Location, lure: LureId): boolean {
  if (lure !== "Lifeblood") return true;
  return !tablesEqual(loc.tables.Basic, loc.tables.Lifeblood);
}

/** Owned castable lures that have a distinct drop table at this spot. */
export function displayLures(
  loc: Location,
  owned: Record<LureId, boolean>,
): LureId[] {
  return usableLures(loc.body, owned).filter((lure) =>
    lureTableDistinct(loc, lure),
  );
}

export function spotsForFish(
  data: GameData,
  fishId: string,
  state: PlayerState,
): SpotHit[] {
  const hits: SpotHit[] = [];
  for (const location of data.locations) {
    if (!isFishableLocation(location)) continue;
    const lures = displayLures(location, state.ownedLures);
    for (const lure of lures) {
      const table = location.tables[lure];
      if (!table) continue;
      const drop = table.find((d) => d.id === fishId);
      if (!drop || drop.pct <= 0) continue;
      hits.push({ location, lure, pct: drop.pct, table });
    }
  }
  hits.sort((a, b) => b.pct - a.pct || a.location.spotName.localeCompare(b.location.spotName));
  return hits;
}

export function bestSpotsForMissing(
  data: GameData,
  state: PlayerState,
  limitPerFish = 3,
): { fishId: string; spots: SpotHit[] }[] {
  const order = data.meta.catalogueOrder;
  const rank = new Map((order ?? []).map((id, i) => [id, i]));
  const missing = Object.values(data.items)
    .filter((i) => i.kind === "reelbug" && !state.caught[i.id])
    .sort(
      (a, b) =>
        (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) ||
        a.displayName.localeCompare(b.displayName),
    );

  return missing
    .map((fish) => ({
      fishId: fish.id,
      spots: spotsForFish(data, fish.id, state).slice(0, limitPerFish),
    }))
    .filter((row) => row.spots.length > 0);
}

/** Best catch % for a fish at a pool given owned lures (0 if unavailable). */
export function bestPctAtPool(
  data: GameData,
  fishId: string,
  poolId: string,
  state: PlayerState,
): number {
  const loc = data.locations.find((l) => l.id === poolId);
  if (!loc) return 0;
  let best = 0;
  for (const lure of displayLures(loc, state.ownedLures)) {
    const drop = loc.tables[lure]?.find((d) => d.id === fishId);
    if (drop && drop.pct > best) best = drop.pct;
  }
  return best;
}

export type BestForEntry = { fishId: string; pct: number; lure: LureId };

/**
 * For each pool, which reelbugs have their absolute best catch rate there
 * (ties included). Optionally limit to uncaught fish and/or a fish id set.
 */
export function bestForByPool(
  data: GameData,
  state: PlayerState,
  opts: { uncaughtOnly?: boolean; fishIds?: string[] } = {},
): Map<string, BestForEntry[]> {
  const fishIdFilter = opts.fishIds?.length ? new Set(opts.fishIds) : null;
  const fishes = Object.values(data.items).filter((i) => {
    if (i.kind !== "reelbug") return false;
    if (opts.uncaughtOnly && state.caught[i.id]) return false;
    if (fishIdFilter && !fishIdFilter.has(i.id)) return false;
    return true;
  });

  const out = new Map<string, BestForEntry[]>();
  for (const fish of fishes) {
    let top = 0;
    const atTop: { poolId: string; pct: number; lure: LureId }[] = [];
    for (const loc of data.locations) {
      if (!isFishableLocation(loc)) continue;
      let localBest = 0;
      let localLure: LureId | null = null;
      for (const lure of displayLures(loc, state.ownedLures)) {
        const drop = loc.tables[lure]?.find((d) => d.id === fish.id);
        if (drop && drop.pct > localBest) {
          localBest = drop.pct;
          localLure = lure;
        }
      }
      if (localBest <= 0 || !localLure) continue;
      if (localBest > top + 1e-9) {
        top = localBest;
        atTop.length = 0;
        atTop.push({ poolId: loc.id, pct: localBest, lure: localLure });
      } else if (Math.abs(localBest - top) < 1e-6) {
        atTop.push({ poolId: loc.id, pct: localBest, lure: localLure });
      }
    }
    for (const hit of atTop) {
      const list = out.get(hit.poolId) ?? [];
      list.push({ fishId: fish.id, pct: hit.pct, lure: hit.lure });
      out.set(hit.poolId, list);
    }
  }

  for (const [, list] of out) {
    list.sort(
      (a, b) =>
        b.pct - a.pct ||
        (data.items[a.fishId]?.displayName ?? a.fishId).localeCompare(
          data.items[b.fishId]?.displayName ?? b.fishId,
        ),
    );
  }
  return out;
}

export function lureLabel(data: GameData, id: LureId): string {
  return data.lures.find((l) => l.id === id)?.displayName ?? id;
}

export function toolLabel(data: GameData, id: string): string {
  return data.tools.find((t) => t.id === id)?.displayName ?? id;
}

/** Reelbugs that only appear in lava bodies (need Lava Lure to cast). */
export function lavaOnlyReelbugIds(data: GameData): Set<string> {
  const bodies = new Map<string, Set<"water" | "lava">>();
  for (const location of data.locations) {
    if (!isFishableLocation(location)) continue;
    for (const table of Object.values(location.tables)) {
      if (!table) continue;
      for (const drop of table) {
        const item = data.items[drop.id];
        if (!item || item.kind !== "reelbug") continue;
        const set = bodies.get(drop.id) ?? new Set();
        set.add(location.body);
        bodies.set(drop.id, set);
      }
    }
  }
  const only = new Set<string>();
  for (const [id, set] of bodies) {
    if (set.size === 1 && set.has("lava")) only.add(id);
  }
  return only;
}
