import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import mapgenie from "./mapgenie.json";
import poolInstances from "./pool-instances.json";
import committedPins from "./spot-pins.json";
import { poolDisplayName } from "./poolLabels";
import {
  bestForByPool,
  bestPctAtPool,
  displayLures,
  lureLabel,
  lureTableDistinct,
  spotsForFish,
} from "./recommend";
import { reelbugSprite } from "./sprites";
import type { GameData, Location, PlayerState } from "./types";

type FishPin = {
  title: string;
  lat: number;
  lng: number;
  region: string;
};

type Atlas = {
  tiles: string;
  bounds: [number, number, number, number];
  center: [number, number];
  zoom: number;
  minZoom: number;
  maxZoom: number;
  pins: FishPin[];
};

type SpotCoord = { lng: number; lat: number };
type SpotPin = SpotCoord & { id: string; pool: string };
type PoolLabels = Record<string, string>;
type PinBundle = { spots: SpotPin[]; labels: PoolLabels };

type PoolInstanceInfo = {
  total: number;
  water: number;
  lava: number;
  scenes: string[];
};

const atlas = mapgenie as Atlas;
const instanceData = poolInstances as {
  pools: Record<string, PoolInstanceInfo>;
};

/** Flip on to restore pin place/drag/rename/download tooling. */
const EDIT_PINS = false;

// Stable key. Older keys are still read for migration so renames/edits survive refreshes.
const PIN_KEY = "reelbugfisher:spot-pins:v11";
const LEGACY_PIN_KEYS = [
  "reelbugfisher:spot-pins:v10",
  "reelbugfisher:spot-pins:v9",
  "reelbugfisher:spot-pins:v8",
  "reelbugfisher:spot-pins:v7",
  "reelbugfisher:spot-pins:v6",
  "reelbugfisher:spot-pins:v5",
  "reelbugfisher:spot-pins:v4",
  "reelbugfisher:spot-pins:v3",
  "reelbugfisher:spot-pins:v2",
  "reelbugfisher:spot-pins:v1",
];

/** Suffixes stripped from table names to get the Maps region tab. */
const ZONE_SUFFIXES = [
  " Deep Boss",
  " Basement",
  " Inside",
  " Entrance",
  " Lower",
  " Upper",
  " East",
  " West",
  " Left",
  " Right",
  " Mid",
  " Deep",
  " Town",
];

function slug(s: string) {
  return s
    .normalize("NFKD")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
}

function pct(n: number) {
  return `${n.toFixed(n >= 10 ? 1 : 2)}%`;
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function locationFish(loc: Location, game: GameData): Set<string> {
  const ids = new Set<string>();
  for (const table of Object.values(loc.tables)) {
    if (!table) continue;
    for (const d of table) {
      if (game.items[d.id]?.kind === "reelbug") ids.add(d.id);
    }
  }
  return ids;
}

function expectedCount(pool: string): number {
  return instanceData.pools[pool]?.total ?? 1;
}

function normalizeLabels(raw: unknown): PoolLabels {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: PoolLabels = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") {
      const t = v.trim();
      if (t) out[k] = t;
    }
  }
  return out;
}

function normalizePins(raw: unknown): SpotPin[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as { spots?: unknown };
  const spots = obj.spots ?? raw;
  if (Array.isArray(spots)) {
    return spots.filter(
      (s): s is SpotPin =>
        !!s &&
        typeof s === "object" &&
        typeof (s as SpotPin).pool === "string" &&
        typeof (s as SpotPin).lng === "number" &&
        typeof (s as SpotPin).lat === "number",
    ).map((s) => ({
      id: s.id || `${s.pool}#${Math.random().toString(36).slice(2, 8)}`,
      pool: s.pool,
      lng: s.lng,
      lat: s.lat,
    }));
  }
  // Legacy map pool -> coord
  if (spots && typeof spots === "object") {
    return Object.entries(spots as Record<string, SpotCoord>).map(
      ([pool, c]) => ({
        id: `${pool}#1`,
        pool,
        lng: c.lng,
        lat: c.lat,
      }),
    );
  }
  return [];
}

function normalizeBundle(raw: unknown): PinBundle {
  if (!raw || typeof raw !== "object") return { spots: [], labels: {} };
  const obj = raw as { spots?: unknown; labels?: unknown };
  return {
    spots: normalizePins(raw),
    labels: normalizeLabels(obj.labels),
  };
}

const bundledBundle = normalizeBundle(committedPins);
const bundledPinCount = bundledBundle.spots.length;

function readStorageBundle(key: string): PinBundle | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return normalizeBundle(JSON.parse(raw));
  } catch {
    return null;
  }
}

function mergeLabels(...parts: PoolLabels[]): PoolLabels {
  const out: PoolLabels = {};
  for (const part of parts) {
    for (const [k, v] of Object.entries(part)) {
      if (v) out[k] = v;
    }
  }
  return out;
}

/** Prefer bundled names that kept a modifier the local auto-name dropped. */
function mergeLabelsKeepModifiers(
  bundled: PoolLabels,
  local: PoolLabels,
): PoolLabels {
  const out = mergeLabels(bundled, local);
  for (const [k, bundledName] of Object.entries(bundled)) {
    const localName = local[k];
    if (!localName || localName === bundledName) continue;
    if (bundledName.startsWith(`${localName} `)) out[k] = bundledName;
  }
  return out;
}

function loadLocalBundle(): PinBundle {
  const current = readStorageBundle(PIN_KEY);
  // Migrate renames from older keys; pin positions come from the current key
  // (or the bundled file on first load) so a key bump can ship coordinate fixes.
  const legacyLabels: PoolLabels[] = [];
  for (const key of [...LEGACY_PIN_KEYS].reverse()) {
    const b = readStorageBundle(key);
    if (!b) continue;
    if (Object.keys(b.labels).length) legacyLabels.push(b.labels);
  }
  return {
    spots: current?.spots ?? [],
    labels: mergeLabels(...legacyLabels, current?.labels ?? {}),
  };
}

function saveLocalBundle(pins: SpotPin[], labels: PoolLabels) {
  localStorage.setItem(PIN_KEY, JSON.stringify({ spots: pins, labels }));
}

function poolLabel(poolId: string, loc: Location | undefined, labels: PoolLabels) {
  return labels[poolId] || poolDisplayName(poolId, loc);
}

/** Region tab for a pool: area name from its label (modifiers stripped), else mapZoneName. */
function pinZone(
  poolId: string,
  loc: Location | undefined,
  labels: PoolLabels,
): string {
  const name = labels[poolId];
  if (name) {
    let area = name.replace(/\s*\([^)]*\)\s*$/u, "").trim();
    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of ZONE_SUFFIXES) {
        if (area.endsWith(suffix)) {
          area = area.slice(0, -suffix.length).trim();
          changed = true;
          break;
        }
      }
    }
    if (area) return area;
  }
  return loc?.mapZoneName || "Unknown";
}

function newPinId(pool: string, existing: SpotPin[]) {
  const n = existing.filter((p) => p.pool === pool).length + 1;
  let id = `${pool}#${n}`;
  const used = new Set(existing.map((p) => p.id));
  while (used.has(id)) {
    id = `${pool}#${n}-${Math.random().toString(36).slice(2, 5)}`;
  }
  return id;
}

function rankCandidates(
  lng: number,
  lat: number,
  locations: Location[],
  game: GameData,
  fishPins: { fishId: string; lng: number; lat: number; region: string }[],
  placedByPool: Map<string, number>,
) {
  const nearby = fishPins.filter(
    (p) => Math.hypot(p.lng - lng, p.lat - lat) < 0.028,
  );
  const nearIds = new Set(nearby.map((p) => p.fishId));
  const nearRegions = new Set(nearby.map((p) => slug(p.region)));
  return [...locations]
    .map((loc) => {
      const fish = locationFish(loc, game);
      const hit = [...nearIds].filter((id) => fish.has(id)).length;
      const cover = nearIds.size ? hit / nearIds.size : 0;
      const zone =
        nearRegions.has(slug(loc.mapZoneName)) ||
        nearRegions.has(slug(loc.spotName))
          ? 1
          : 0;
      const placed = placedByPool.get(loc.id) ?? 0;
      const expect = expectedCount(loc.id);
      const remaining = Math.max(0, expect - placed);
      const needBoost = remaining > 0 ? 2 : 0;
      const score = cover * 10 + zone * 3 + hit * 0.2 + needBoost;
      return { loc, score, hit, nearby: nearby.length, placed, expect, remaining };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.remaining - a.remaining ||
        a.loc.spotName.localeCompare(b.loc.spotName),
    );
}

export function MapsPanel({
  game,
  state,
  onOpenGuide,
  focusFishId = null,
  onFocusApplied,
}: {
  game: GameData;
  state: PlayerState;
  onOpenGuide: (fishId: string) => void;
  focusFishId?: string | null;
  onFocusApplied?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const pendingMarker = useRef<maplibregl.Marker | null>(null);
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);
  const placingRef = useRef(false);
  const [placing, setPlacing] = useState(false);
  const [pending, setPending] = useState<SpotCoord | null>(null);
  const [pins, setPins] = useState<SpotPin[]>(() => {
    if (!EDIT_PINS) return bundledBundle.spots;
    const local = loadLocalBundle();
    // Prefer editor edits only when they look like a continuation of this bundle.
    if (
      local.spots.length &&
      local.spots.length >= Math.min(20, bundledBundle.spots.length || 20)
    ) {
      return local.spots;
    }
    return bundledBundle.spots.length ? bundledBundle.spots : local.spots;
  });
  const [labels, setLabels] = useState<PoolLabels>(() => {
    if (!EDIT_PINS) return { ...bundledBundle.labels };
    const local = loadLocalBundle();
    // Bundled defaults, then local renames — but restore modifiers dropped by old auto-names.
    return mergeLabelsKeepModifiers(bundledBundle.labels, local.labels);
  });
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [assignQuery, setAssignQuery] = useState("");
  const [bugQuery, setBugQuery] = useState("");
  const [fishFilters, setFishFilters] = useState<string[]>([]);
  const [showJunk, setShowJunk] = useState(false);
  const [bestOnly, setBestOnly] = useState(false);
  const [uncaughtOnly, setUncaughtOnly] = useState(false);

  const fishPins = useMemo(() => {
    const bySlug = new Map<string, string>();
    for (const item of Object.values(game.items)) {
      if (item.kind !== "reelbug") continue;
      bySlug.set(slug(item.displayName), item.id);
    }
    return atlas.pins
      .map((p) => {
        const fishId = bySlug.get(slug(p.title));
        return fishId ? { ...p, fishId } : null;
      })
      .filter((p): p is FishPin & { fishId: string } => !!p);
  }, [game]);

  const reelbugs = useMemo(() => {
    const bugs = Object.values(game.items).filter((i) => i.kind === "reelbug");
    const order = game.meta.catalogueOrder;
    if (!order?.length) {
      return [...bugs].sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...bugs].sort(
      (a, b) =>
        (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) ||
        a.displayName.localeCompare(b.displayName),
    );
  }, [game]);

  const fishable = useMemo(() => {
    return game.locations.filter((loc) => {
      const n = locationFish(loc, game).size;
      return showJunk ? true : n > 0;
    });
  }, [game, showJunk]);

  const placedByPool = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pins) m.set(p.pool, (m.get(p.pool) ?? 0) + 1);
    return m;
  }, [pins]);

  const poolFish = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const loc of game.locations) {
      m.set(loc.id, locationFish(loc, game));
    }
    return m;
  }, [game]);

  /** Pools that are the absolute best rate for ≥1 matching fish (gold rings). */
  const championByPool = useMemo(() => {
    return bestForByPool(game, state, {
      uncaughtOnly,
      fishIds: fishFilters.length ? fishFilters : undefined,
    });
  }, [uncaughtOnly, fishFilters, game, state]);

  const visiblePins = useMemo(() => {
    return pins.filter((p) => {
      const loc = game.locations.find((l) => l.id === p.pool);
      if (!loc) return false;
      const fish = poolFish.get(p.pool) ?? new Set<string>();

      if (bestOnly && !championByPool.has(p.pool)) return false;

      if (fishFilters.length) {
        if (!fishFilters.some((id) => fish.has(id))) return false;
      }

      if (uncaughtOnly) {
        const relevant = fishFilters.length
          ? fishFilters.filter((id) => fish.has(id))
          : [...fish];
        if (!relevant.some((id) => !state.caught[id])) return false;
      }

      return true;
    });
  }, [
    pins,
    game,
    state,
    fishFilters,
    poolFish,
    bestOnly,
    uncaughtOnly,
    championByPool,
  ]);

  /** Gold-ring: best-rate pools for the active fish set (uncaught and/or filters). */
  const bestPoolIds = useMemo(() => {
    if (bestOnly || uncaughtOnly) {
      return new Set(
        [...championByPool.keys()].filter((id) =>
          visiblePins.some((p) => p.pool === id),
        ),
      );
    }
    if (fishFilters.length !== 1) return new Set<string>();
    const fishId = fishFilters[0];
    const rates = new Map<string, number>();
    let top = 0;
    for (const pin of visiblePins) {
      if (rates.has(pin.pool)) continue;
      const rate = bestPctAtPool(game, fishId, pin.pool, state);
      rates.set(pin.pool, rate);
      if (rate > top) top = rate;
    }
    if (top <= 0) return new Set<string>();
    const ids = new Set<string>();
    for (const [pool, rate] of rates) {
      if (Math.abs(rate - top) < 1e-6) ids.add(pool);
    }
    return ids;
  }, [
    bestOnly,
    uncaughtOnly,
    championByPool,
    fishFilters,
    visiblePins,
    game,
    state,
  ]);

  const listedPins = visiblePins;

  useEffect(() => {
    if (!focusFishId) return;
    setFishFilters([focusFishId]);
    setBugQuery("");
    onFocusApplied?.();
  }, [focusFishId, onFocusApplied]);

  const bugSuggestions = useMemo(() => {
    const q = bugQuery.trim().toLowerCase();
    if (!q) return [];
    return reelbugs
      .filter(
        (b) =>
          !fishFilters.includes(b.id) &&
          (b.displayName.toLowerCase().includes(q) ||
            b.id.toLowerCase().includes(q)),
      )
      .slice(0, 12);
  }, [bugQuery, reelbugs, fishFilters]);

  const stillNeeded = useMemo(() => {
    return fishable
      .map((loc) => {
        const placed = placedByPool.get(loc.id) ?? 0;
        const expect = expectedCount(loc.id);
        return { loc, placed, expect, remaining: Math.max(0, expect - placed) };
      })
      .filter((r) => r.remaining > 0)
      .sort((a, b) => b.remaining - a.remaining || a.loc.spotName.localeCompare(b.loc.spotName));
  }, [fishable, placedByPool]);

  const suggestions = useMemo(() => {
    if (!pending) return [];
    const q = assignQuery.trim().toLowerCase();
    // Allow re-picking a pool that still needs more instances, or any if filtering
    let ranked = rankCandidates(
      pending.lng,
      pending.lat,
      fishable,
      game,
      fishPins,
      placedByPool,
    );
    if (q) {
      ranked = ranked.filter((r) => {
        const name = poolLabel(r.loc.id, r.loc, labels).toLowerCase();
        return (
          name.includes(q) ||
          r.loc.spotName.toLowerCase().includes(q) ||
          r.loc.mapZoneName.toLowerCase().includes(q) ||
          r.loc.id.toLowerCase().includes(q)
        );
      });
    } else {
      // Prefer locations that still need pins, but keep a few extras
      const need = ranked.filter((r) => r.remaining > 0);
      const extra = ranked.filter((r) => r.remaining <= 0).slice(0, 8);
      ranked = [...need, ...extra];
    }
    return ranked;
  }, [pending, fishable, game, fishPins, placedByPool, assignQuery, labels]);

  useEffect(() => {
    if (!EDIT_PINS) return;
    saveLocalBundle(pins, labels);
  }, [pins, labels]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const map = new maplibregl.Map({
      container: host,
      style: {
        version: 8,
        sources: {
          pharloom: {
            type: "raster",
            tiles: [`${import.meta.env.BASE_URL}${atlas.tiles.replace(/^\//, "")}`],
            tileSize: 256,
            bounds: atlas.bounds,
            minzoom: atlas.minZoom,
            maxzoom: atlas.maxZoom,
            attribution: "Silksong © Team Cherry",
          },
        },
        layers: [{ id: "pharloom", type: "raster", source: "pharloom" }],
        glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
      },
      center: atlas.center,
      zoom: atlas.zoom,
      minZoom: atlas.minZoom,
      maxZoom: atlas.maxZoom,
      maxBounds: [
        [atlas.bounds[0] - 0.05, atlas.bounds[1] - 0.05],
        [atlas.bounds[2] + 0.05, atlas.bounds[3] + 0.05],
      ],
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current = map;
    const onClick = (e: maplibregl.MapMouseEvent) => {
      if (!placingRef.current) return;
      const t = e.originalEvent.target as HTMLElement | null;
      if (t?.closest(".spot-pin")) return;
      setPending({ lng: e.lngLat.lng, lat: e.lngLat.lat });
      setAssignQuery("");
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      pendingMarker.current?.remove();
      pendingMarker.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  placingRef.current = placing;

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = placing ? "crosshair" : "";
  }, [placing]);

  useEffect(() => {
    const map = mapRef.current;
    pendingMarker.current?.remove();
    pendingMarker.current = null;
    if (!map || !pending) return;
    const el = document.createElement("div");
    el.className = "spot-pin pending";
    pendingMarker.current = new maplibregl.Marker({ element: el, anchor: "center" })
      .setLngLat([pending.lng, pending.lat])
      .addTo(map);
  }, [pending]);

  const selectedPin = selectedPinId
    ? pins.find((p) => p.id === selectedPinId)
    : null;
  const selectedPoolId = selectedPin?.pool ?? null;
  const pool = selectedPin
    ? game.locations.find((l) => l.id === selectedPin.pool)
    : null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    hoverPopupRef.current?.remove();
    hoverPopupRef.current = null;
    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    const hideHover = () => {
      hoverPopupRef.current?.remove();
      hoverPopupRef.current = null;
    };

    for (const pin of visiblePins) {
      const loc = game.locations.find((l) => l.id === pin.pool);
      if (!loc) continue;
      const name = poolLabel(pin.pool, loc, labels);
      const sameTable = selectedPoolId !== null && pin.pool === selectedPoolId;
      const isBest = bestPoolIds.has(pin.pool);
      const el = document.createElement("button");
      el.type = "button";
      const life = lureTableDistinct(loc, "Lifeblood") && !!loc.tables.Lifeblood;
      el.className = [
        "spot-pin",
        loc.body === "lava" ? "lava" : "",
        life ? "lifeblood" : "",
        isBest ? "best" : "",
        sameTable ? "active" : "",
        selectedPinId === pin.id ? "focus" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const oddsLines: string[] = [];
      let tipBestLabel = "";
      const champs = championByPool.get(pin.pool) ?? [];
      if (bestOnly) {
        for (const c of champs) {
          const fishName = game.items[c.fishId]?.displayName ?? c.fishId;
          oddsLines.push(
            `${fishName}: ${pct(c.pct)} ${lureLabel(game, c.lure)}`,
          );
        }
        tipBestLabel = champs.length
          ? `Best for ${champs.length} species`
          : "";
      } else {
        const poolIds = poolFish.get(pin.pool) ?? new Set<string>();
        let fishIds: string[];
        if (fishFilters.length) {
          fishIds = fishFilters.filter((id) => poolIds.has(id));
        } else if (uncaughtOnly) {
          fishIds = [...poolIds].filter((id) => !state.caught[id]);
        } else {
          fishIds = [];
        }
        if (uncaughtOnly) {
          fishIds = fishIds.filter((id) => !state.caught[id]);
        }
        const scored: { line: string; pct: number }[] = [];
        for (const fishId of fishIds) {
          const fishName = game.items[fishId]?.displayName ?? fishId;
          const hits = spotsForFish(game, fishId, state).filter(
            (h) => h.location.id === pin.pool,
          );
          if (!hits.length) continue;
          const best = Math.max(...hits.map((h) => h.pct));
          const odds = hits
            .map((h) => `${pct(h.pct)} ${lureLabel(game, h.lure)}`)
            .join(" · ");
          scored.push({ line: `${fishName}: ${odds}`, pct: best });
        }
        scored.sort((a, b) => b.pct - a.pct);
        for (const s of scored) oddsLines.push(s.line);
        if (isBest) {
          tipBestLabel =
            champs.length > 1
              ? `Best for ${champs.length} species`
              : champs.length === 1
                ? `Best for ${game.items[champs[0].fishId]?.displayName ?? champs[0].fishId}`
                : fishFilters.length === 1
                  ? "Best rate"
                  : "Best spot";
        }
      }

      const ariaBits = [name, ...oddsLines];
      if (tipBestLabel) ariaBits.push(tipBestLabel);
      el.setAttribute("aria-label", ariaBits.join(" — "));

      el.addEventListener("mouseenter", () => {
        hideHover();
        const html = [
          `<div class="map-pin-tip-name">${escapeHtml(name)}</div>`,
          bestOnly && oddsLines.length
            ? `<div class="map-pin-tip-best">Best spot for</div>`
            : "",
          ...oddsLines.map(
            (line) =>
              `<div class="map-pin-tip-odds">${escapeHtml(line)}</div>`,
          ),
          !bestOnly && tipBestLabel
            ? `<div class="map-pin-tip-best">${escapeHtml(tipBestLabel)}</div>`
            : "",
          !oddsLines.length && life
            ? `<div class="map-pin-tip-odds">Lifeblood table differs</div>`
            : "",
        ]
          .filter(Boolean)
          .join("");
        const popup = new maplibregl.Popup({
          closeButton: false,
          closeOnClick: false,
          offset: 14,
          className: "map-pin-tip",
          maxWidth: "280px",
        })
          .setLngLat([pin.lng, pin.lat])
          .setHTML(html)
          .addTo(map);
        hoverPopupRef.current = popup;
      });
      el.addEventListener("mouseleave", hideHover);

      el.addEventListener("click", (e) => {
        e.stopPropagation();
        hideHover();
        setSelectedPinId(pin.id);
        setPending(null);
      });
      const marker = new maplibregl.Marker({
        element: el,
        anchor: "center",
        draggable: placing,
      })
        .setLngLat([pin.lng, pin.lat])
        .addTo(map);
      if (placing) {
        marker.on("dragend", () => {
          const ll = marker.getLngLat();
          setPins((list) =>
            list.map((p) =>
              p.id === pin.id ? { ...p, lng: ll.lng, lat: ll.lat } : p,
            ),
          );
        });
      }
      markersRef.current.push(marker);
    }

    return () => {
      hideHover();
    };
  }, [
    visiblePins,
    labels,
    game,
    state,
    selectedPinId,
    selectedPoolId,
    placing,
    bestPoolIds,
    fishFilters,
    bestOnly,
    uncaughtOnly,
    championByPool,
    poolFish,
  ]);

  useEffect(() => {
    if (
      selectedPinId &&
      !visiblePins.some((p) => p.id === selectedPinId)
    ) {
      setSelectedPinId(null);
    }
  }, [visiblePins, selectedPinId]);
  const lures = pool ? displayLures(pool, state.ownedLures) : [];
  const poolExpect = pool ? expectedCount(pool.id) : 0;
  const poolPlaced = pool ? placedByPool.get(pool.id) ?? 0 : 0;

  const totalExpected = useMemo(
    () => fishable.reduce((n, loc) => n + expectedCount(loc.id), 0),
    [fishable],
  );

  function assign(poolId: string) {
    if (!pending) return;
    const id = newPinId(poolId, pins);
    setPins((list) => [
      ...list,
      { id, pool: poolId, lng: pending.lng, lat: pending.lat },
    ]);
    setSelectedPinId(id);
    setPending(null);
  }

  function removePin(id: string) {
    setPins((list) => list.filter((p) => p.id !== id));
    if (selectedPinId === id) setSelectedPinId(null);
  }

  function renamePool(poolId: string, name: string) {
    setLabels((prev) => {
      const next = { ...prev };
      const trimmed = name.trim();
      const loc = game.locations.find((l) => l.id === poolId);
      if (!trimmed || trimmed === loc?.spotName) delete next[poolId];
      else next[poolId] = trimmed;
      return next;
    });
  }

  function downloadPins() {
    const blob = new Blob(
      [JSON.stringify({ spots: pins, labels }, null, 2)],
      { type: "application/json" },
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "spot-pins.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function flyToPin(id: string) {
    setSelectedPinId(id);
    const pin = pins.find((p) => p.id === id);
    const map = mapRef.current;
    if (!pin || !map) return;
    map.easeTo({ center: [pin.lng, pin.lat], zoom: Math.max(map.getZoom(), 13) });
  }

  function fitPins(pts: SpotPin[]) {
    const map = mapRef.current;
    if (!map) return;
    if (!pts.length) {
      map.easeTo({ center: atlas.center, zoom: atlas.zoom });
      return;
    }
    if (pts.length === 1) {
      map.easeTo({
        center: [pts[0].lng, pts[0].lat],
        zoom: Math.max(map.getZoom(), 12),
      });
      return;
    }
    const b = new maplibregl.LngLatBounds(
      [pts[0].lng, pts[0].lat],
      [pts[0].lng, pts[0].lat],
    );
    for (const p of pts) b.extend([p.lng, p.lat]);
    map.fitBounds(b, { padding: 80, maxZoom: 13, duration: 600 });
  }

  function addFishFilter(id: string) {
    setFishFilters((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setBugQuery("");
  }

  function removeFishFilter(id: string) {
    setFishFilters((prev) => prev.filter((x) => x !== id));
  }

  useEffect(() => {
    if (bestOnly || uncaughtOnly) {
      fitPins(visiblePins);
      return;
    }
    if (!fishFilters.length) return;
    const pts = pins.filter((p) => {
      const fish = poolFish.get(p.pool);
      return !!fish && fishFilters.some((id) => fish.has(id));
    });
    fitPins(pts);
  }, [fishFilters, bestOnly, uncaughtOnly, pins, poolFish, visiblePins]);

  return (
    <section className="panel maps-panel">
      <h2>Maps</h2>
      <p className="hint">
        {EDIT_PINS ? (
          <>
            One pin per physical fishing hole. Game data lists{" "}
            <strong>{totalExpected}</strong> Surface Water / Lava regions across{" "}
            {fishable.length} loot tables — many tables share one table across
            several holes. Placed {pins.length}.
          </>
        ) : (
          <>
            All the fishing locations in Pharloom. You can filter by reelbug, and click a pin to see what you can catch at that location.
          </>
        )}
      </p>
      <div className="map-toolbar">
        {EDIT_PINS && (
          <>
            <button
              type="button"
              className={`tab${placing ? " active" : ""}`}
              onClick={() => {
                setPlacing((v) => !v);
                setPending(null);
              }}
            >
              Place spots
            </button>
            <button type="button" className="ghost" onClick={downloadPins}>
              Download pin JSON
            </button>
            <button
              type="button"
              className="ghost"
              title="Replace pin positions with the auto-placed set. Keeps your location renames."
              onClick={() => {
                setPins(bundledBundle.spots);
                // Keep editor renames; restore modifiers dropped by old auto-names.
                setLabels((prev) =>
                  mergeLabelsKeepModifiers(bundledBundle.labels, prev),
                );
                setSelectedPinId(null);
                setPending(null);
              }}
            >
              Load auto pins ({bundledPinCount})
            </button>
          </>
        )}
        {EDIT_PINS && (
          <label className="map-check">
            <input
              type="checkbox"
              checked={showJunk}
              onChange={(e) => setShowJunk(e.target.checked)}
            />
            Include junk-only tables
          </label>
        )}
        <label className="map-check" title="Only holes that are the best catch rate for at least one reelbug">
          <input
            type="checkbox"
            checked={bestOnly}
            onChange={(e) => setBestOnly(e.target.checked)}
          />
          Best spots only
        </label>
        <label
          className="map-check"
          title="Only holes that can still yield a fish you have not caught; best-of-uncaught holes stay gold"
        >
          <input
            type="checkbox"
            checked={uncaughtOnly}
            onChange={(e) => setUncaughtOnly(e.target.checked)}
          />
          Uncaught only
        </label>
        <span className="map-legend" title="Blue pins change catches with the Lifeblood Lure">
          <span className="map-legend-swatch lifeblood" />
          Lifeblood table
        </span>
      </div>
      <div className="map-bug-filter">
        <div className="map-bug-search-wrap">
          <input
            className="search map-bug-search"
            value={bugQuery}
            onChange={(e) => setBugQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && bugSuggestions[0]) {
                e.preventDefault();
                addFishFilter(bugSuggestions[0].id);
              }
              if (e.key === "Escape") setBugQuery("");
            }}
            placeholder="Find a reelbug…"
            aria-label="Filter map by reelbug"
            autoComplete="off"
          />
          {bugSuggestions.length > 0 && (
            <div className="map-bug-suggestions" role="listbox">
              {bugSuggestions.map((b) => {
                const art = reelbugSprite(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="map-bug-suggestion"
                    role="option"
                    onClick={() => addFishFilter(b.id)}
                  >
                    {art && <img src={art} alt="" />}
                    {b.displayName}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {fishFilters.length > 0 && (
          <div className="map-bug-chips">
            {fishFilters.map((id) => {
              const item = game.items[id];
              const art = reelbugSprite(id);
              return (
                <button
                  key={id}
                  type="button"
                  className="map-bug-chip"
                  onClick={() => removeFishFilter(id)}
                  title={`Remove ${item?.displayName ?? id}`}
                >
                  {art && <img src={art} alt="" />}
                  {item?.displayName ?? id}
                  <span aria-hidden="true">×</span>
                </button>
              );
            })}
            <button
              type="button"
              className="ghost map-bug-clear"
              onClick={() => setFishFilters([])}
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      <div className="map-layout">
        <div className="map-viewport-col">
          <div ref={hostRef} className="map-viewport maplibre-host" />
        </div>
        <div className="map-side">
          {placing && pending ? (
            <>
              <h3>Assign this pin</h3>
              <p className="hint" style={{ marginTop: 0 }}>
                Same loot table can be chosen more than once. Numbers are
                Surface Water / Lava regions in the game files (can be higher
                than “player-facing” pools).
              </p>
              <input
                className="search"
                value={assignQuery}
                onChange={(e) => setAssignQuery(e.target.value)}
                placeholder="Filter locations…"
              />
              <div className="map-pin-list">
                {suggestions.length === 0 && (
                  <p className="empty">No locations match.</p>
                )}
                {suggestions.map(({ loc, hit, placed, expect, remaining }) => {
                  const info = instanceData.pools[loc.id];
                  const name = poolLabel(loc.id, loc, labels);
                  return (
                    <button
                      key={loc.id}
                      type="button"
                      className="map-pin-item"
                      onClick={() => assign(loc.id)}
                    >
                      <span>
                        {name}
                        <span className="map-pin-count">
                          {loc.mapZoneName} · {placed}/{expect}
                          {remaining > 0 ? ` · need ${remaining}` : " · full"}
                          {info
                            ? ` · ${info.water}w/${info.lava}l`
                            : ""}
                          {hit ? ` · ${hit} nearby fish` : ""}
                          {name !== loc.spotName ? ` · was ${loc.spotName}` : ""}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <button type="button" className="ghost" onClick={() => setPending(null)}>
                Cancel click
              </button>
            </>
          ) : (
            <>
              <h3>
                {bestOnly && uncaughtOnly
                  ? "Best for uncaught"
                  : bestOnly
                    ? "Best spots"
                    : uncaughtOnly
                      ? "Uncaught fish"
                      : fishFilters.length
                        ? fishFilters
                            .map((id) => game.items[id]?.displayName ?? id)
                            .join(" · ")
                        : "All spots"}
              </h3>
              <p className="hint" style={{ marginTop: 0 }}>
                {listedPins.length} pin{listedPins.length === 1 ? "" : "s"}
                {bestOnly
                  ? " · top rate for ≥1 species"
                  : uncaughtOnly
                    ? " · has ≥1 uncaught · gold = best for one"
                    : fishFilters.length > 1
                      ? " · any selected bug"
                      : ""}
                {EDIT_PINS
                  ? ` · ${stillNeeded.length} tables still short of file count`
                  : ""}
              </p>
              {EDIT_PINS && placing && stillNeeded.length > 0 && (
                <div className="map-need-list">
                  {stillNeeded.slice(0, 12).map(({ loc, placed, expect, remaining }) => (
                    <div key={loc.id} className="map-need-item">
                      {poolLabel(loc.id, loc, labels)}{" "}
                      <span className="map-pin-count">
                        {placed}/{expect} · need {remaining}
                        {instanceData.pools[loc.id]
                          ? ` · ${instanceData.pools[loc.id].water}w/${instanceData.pools[loc.id].lava}l`
                          : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="map-pin-list">
                {listedPins.map((pin) => {
                  const loc = game.locations.find((l) => l.id === pin.pool);
                  if (!loc) return null;
                  return (
                    <button
                      key={pin.id}
                      type="button"
                      className={`map-pin-item${selectedPoolId === pin.pool ? " active" : ""}`}
                      onClick={() => flyToPin(pin.id)}
                    >
                      {poolLabel(pin.pool, loc, labels)}
                      {loc.body === "lava" ? " · lava" : ""}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {pool && selectedPin && (
            <div className="map-pool-detail">
              {EDIT_PINS ? (
                <label className="map-rename">
                  <span className="map-rename-label">
                    Table name
                    {poolPlaced > 1 ? ` · ${poolPlaced} pins` : ""}
                  </span>
                  <input
                    type="text"
                    className="map-rename-input"
                    value={labels[pool.id] ?? pool.spotName}
                    onChange={(e) => renamePool(pool.id, e.target.value)}
                    placeholder={pool.spotName}
                    aria-label="Rename loot table for all its pins"
                  />
                </label>
              ) : (
                <h4 className="map-rename-label" style={{ margin: "0 0 0.35rem" }}>
                  {poolLabel(pool.id, pool, labels)}
                  {poolPlaced > 1 ? ` · ${poolPlaced} pins` : ""}
                </h4>
              )}
              <p className="hint" style={{ marginTop: 0 }}>
                {EDIT_PINS ? (
                  <>
                    Shared by every pin on this loot table
                    {labels[pool.id] && labels[pool.id] !== pool.spotName
                      ? ` · game id “${pool.spotName}”`
                      : ""}
                    {" · "}
                    {pool.mapZoneName}
                    {pool.body === "lava" ? " · lava" : " · water"} ·{" "}
                    {poolPlaced}/{poolExpect} placed
                    {instanceData.pools[pool.id]
                      ? ` (${instanceData.pools[pool.id].water}w/${instanceData.pools[pool.id].lava}l in files)`
                      : ""}
                  </>
                ) : (
                  <>
                    {pinZone(pool.id, pool, labels)}
                    {pool.body === "lava" ? " · lava" : " · water"}
                    {poolPlaced > 1 ? ` · ${poolPlaced} holes` : ""}
                  </>
                )}
              </p>
              {lures.length === 0 ? (
                <p className="empty">No usable lure owned for this body.</p>
              ) : (
                lures.map((lure) => {
                  const table = pool.tables[lure] ?? [];
                  return (
                    <div key={lure} style={{ marginBottom: "0.65rem" }}>
                      <div className="loc-lure">{lureLabel(game, lure)}</div>
                      <div className="drops">
                        {table.map((d) => {
                          const item = game.items[d.id];
                          const art = reelbugSprite(d.id);
                          const isJunk = item?.kind === "junk" || d.id === "Junk";
                          return (
                            <span
                              key={d.id}
                              className={`drop${isJunk ? " junk" : ""}${item?.kind === "reelbug" && !state.caught[d.id] ? " hit" : ""}`}
                            >
                              {art && <img src={art} alt="" />}
                              {item?.displayName ?? d.id} {pct(d.pct)}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
              {EDIT_PINS && placing && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => removePin(selectedPin.id)}
                >
                  Remove this pin
                </button>
              )}
              {(!EDIT_PINS || !placing) && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    const table = lures[0] ? pool.tables[lures[0]] ?? [] : [];
                    const top = table.find(
                      (d) => game.items[d.id]?.kind === "reelbug",
                    );
                    if (top) onOpenGuide(top.id);
                  }}
                >
                  Open in guide
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
