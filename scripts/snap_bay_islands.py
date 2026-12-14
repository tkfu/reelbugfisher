#!/usr/bin/env python3
"""Translate disconnected Pharloom Bay island pin clusters onto MapGenie insets.

The main Bay town (bay_01) stays on the connected world map. Isolated island
groups are Hawaii-style insets on MapGenie — relative pin layout is kept;
only the cluster centroid is moved.
"""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SCENE_GROUP = [
    ("bay_island_twins", "Bay_Island_Twins"),
    ("bay_island_clam", "Bay_Island_Clam"),
    ("bay_island_pillars", "Bay_Island_Pillars"),
    ("bay_island_tavern", "Bay_Island_Tavern"),
    ("bay_island_test", "Bay_Island_Test"),
    ("bay_island_basement", "Bay_Island"),
    ("bay_island", "Bay_Island"),
    ("bay_mansion", "Bay_Mansion"),
    ("bay_fort", "Bay_Fort"),
    ("bay_cave", "Kelp_Forest"),
]

# (display name, pool-name stem, lng, lat) — stem is stripped so modifiers stay
# e.g. "Bay Kelp East" + stem "Bay Kelp" → "Drowned Depths East"
TARGETS = {
    "Bay_Mansion": ("Saltbreak Manor", "Bay Mansion", -0.409856, 0.718371),
    "Bay_Island_Twins": ("Twin Isles", "Bay Twins", -0.269956, 0.695325),
    "Bay_Island_Clam": ("Clambite Cove", "Bay Clam", -0.352951, 0.706857),
    "Bay_Island_Test": ("Sharpshoal Reef", "Bay Reef", -0.458050, 0.682153),
    "Kelp_Forest": ("Drowned Depths", "Bay Kelp", -0.367643, 0.794966),
    "Bay_Island": ("Gamorga", "Bay Blue Island", -0.242207, 0.806167),
    "Bay_Island_Tavern": ("The Salty Shell", "Bay Tavern", -0.28712, 0.72792),
    "Bay_Island_Pillars": ("The Pillars", "Bay Pillars", -0.32890, 0.71208),
    "Bay_Fort": ("Scourer's Fort", "Bay Fort", -0.1950, 0.6980),
}


def label_with_modifier(pool: str, area: str, stem: str) -> str:
    """Replace the pool stem with the area name; keep modifiers in parentheses."""
    if pool == stem:
        return area
    prefix = stem + " "
    if pool.startswith(prefix):
        return f"{area} ({pool[len(prefix):]})"
    return area


def group_for_scene(scene: str) -> str | None:
    for prefix, g in SCENE_GROUP:
        if scene == prefix or scene.startswith(prefix):
            return g
    return None


def main() -> None:
    pi = json.loads((ROOT / "src/pool-instances.json").read_text())["pools"]
    pool_group: dict[str, str] = {}
    for pool, info in pi.items():
        groups = {group_for_scene(i["scene"]) for i in info["instances"]}
        groups.discard(None)
        if len(groups) == 1:
            pool_group[pool] = next(iter(groups))

    pins_path = ROOT / "src/spot-pins.json"
    bundle = json.loads(pins_path.read_text())
    labels = dict(bundle.get("labels") or {})
    spots = bundle["spots"]

    by_pool: dict[str, list] = defaultdict(list)
    for s in spots:
        by_pool[s["pool"]].append(s)

    group_pins: dict[str, list] = defaultdict(list)
    for pool, g in pool_group.items():
        if g in TARGETS:
            group_pins[g].extend(by_pool.get(pool, []))

    n = 0
    for g, pins in sorted(group_pins.items()):
        name, stem, tlng, tlat = TARGETS[g]
        if not pins:
            continue
        cx = sum(p["lng"] for p in pins) / len(pins)
        cy = sum(p["lat"] for p in pins) / len(pins)
        dlng, dlat = tlng - cx, tlat - cy
        print(f"{g} → {name}: Δ=({dlng:+.4f},{dlat:+.4f}) n={len(pins)}")
        for p in pins:
            p["lng"] = round(p["lng"] + dlng, 8)
            p["lat"] = round(p["lat"] + dlat, 8)
            n += 1
        for pool, gg in pool_group.items():
            if gg == g:
                labels[pool] = label_with_modifier(pool, name, stem)

    for pool in ("Bay Left", "Bay Town"):
        if pool in by_pool:
            labels[pool] = label_with_modifier(pool, "Pharloom Bay", "Bay")

    pins_path.write_text(json.dumps({"spots": spots, "labels": labels}, indent=2) + "\n")
    print(f"updated {n} pins → {pins_path}")


if __name__ == "__main__":
    main()
