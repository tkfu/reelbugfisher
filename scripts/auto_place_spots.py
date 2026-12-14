#!/usr/bin/env python3
"""Place fishing pins using Silksong's GameMap.GetMapPosition logic.

Game formula (GameMap.decompiled.cs):

    size = BoundsSprite.bounds.size * scene.localScale
    map = scenePos - size/2 + (posInScene / sceneSize) * size

where scenePos is GameMap-local (child.localPosition + parent.localPosition)
and sceneSize is the TileMap width/height.

MapGenie lng/lat comes from a global affine fit of those GameMap coordinates
against high-confidence template matches of room sprites on the tile canvas.
"""

from __future__ import annotations

import json
import math
import re
import warnings
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import UnityPy
from PIL import Image
from UnityPy import config

config.FALLBACK_UNITY_VERSION = "6000.0.61f1"
warnings.filterwarnings("ignore")

ROOT = Path("/Users/jon/scratchpad/reelbugfisher")
AA = Path(
    "/Users/jon/Library/Application Support/Steam/steamapps/common/"
    "Hollow Knight Silksong/Hollow Knight Silksong.app/Contents/Resources/"
    "Data/StreamingAssets/aa/StandaloneOSX"
)
SCENES = AA / "scenes_scenes_scenes"
ATLAS_DIR = AA / "atlases_assets_assets/sprites/_atlases"
OUT_PINS = ROOT / "src/spot-pins.json"
CACHE = ROOT / "scripts/.cache"
CACHE.mkdir(parents=True, exist_ok=True)

MATCH_ZOOM = 13
MIN_MATCH = 0.65

# Scenes with fishing water/lava that have no usable pause-map coverage
# (e.g. abyss_09 = vertical lava ascent out of The Abyss).
UNMAPPED_SCENES = frozenset({"abyss_09"})


# ---------------------------------------------------------------------------
# Sprites (full rect → unity size; image for template matching only)
# ---------------------------------------------------------------------------
def load_sprites() -> dict:
    sprites: dict = {}
    for bname in ("hornet_map.spriteatlas.bundle", "hornet_map_patch.spriteatlas.bundle"):
        env = UnityPy.load(str(ATLAS_DIR / bname))
        for obj in env.objects:
            if obj.type.name != "Sprite":
                continue
            try:
                d = obj.read()
                n = getattr(d, "m_Name", "") or ""
                if not n or n.startswith("Wide_map") or "rough" in n.lower():
                    continue
                r = d.m_Rect
                ppu = float(getattr(d, "m_PixelsToUnits", None) or 100)
                pivot = d.m_Pivot
                img = d.image
            except Exception:
                continue
            # Prefer the larger rect when duplicates exist (skip 6×6 stubs)
            area = float(r.width) * float(r.height)
            prev = sprites.get(n)
            if prev and prev["area"] >= area:
                continue
            sprites[n] = {
                "w_u": float(r.width) / ppu,
                "h_u": float(r.height) / ppu,
                "pivot": (float(pivot.x), float(pivot.y)),
                "ppu": ppu,
                "img": img,
                "area": area,
            }
    return sprites


# ---------------------------------------------------------------------------
# GameMapScene pieces — scenePos & scale as GetSceneInfo / GetMapPosition use
# ---------------------------------------------------------------------------
def load_pieces(sprites: dict) -> dict[str, dict]:
    maps = UnityPy.load(str(AA / "maps_assets_all.bundle"))
    gos, transforms = {}, {}
    for obj in maps.objects:
        try:
            if obj.type.name == "GameObject":
                gos[obj.path_id] = obj.read_typetree()
            elif obj.type.name == "Transform":
                transforms[obj.path_id] = obj.read_typetree()
        except Exception:
            pass

    def comps(go):
        out = []
        for c in go.get("m_Component") or []:
            if isinstance(c, dict):
                comp = c.get("component") or c
                if isinstance(comp, dict) and "m_PathID" in comp:
                    out.append(comp["m_PathID"])
        return out

    tpid_to_name: dict[int, str] = {}
    for go in gos.values():
        name = go.get("m_Name") or ""
        for cid in comps(go):
            if cid in transforms:
                tpid_to_name[cid] = name

    pieces = {}
    for obj in maps.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        try:
            t = obj.read_typetree()
        except Exception:
            continue
        if "fullSprite" not in t or "mappedParent" not in t:
            continue
        go = gos.get((t.get("m_GameObject") or {}).get("m_PathID"))
        if not go:
            continue
        name = go.get("m_Name") or ""
        if not name or name.startswith("Wide_map") or name not in sprites:
            continue
        tpid = next((cid for cid in comps(go) if cid in transforms), None)
        if tpid is None:
            continue
        tr = transforms[tpid]
        ls = tr.get("m_LocalScale") or {}
        sx = float(ls.get("x") or 1)
        sy = float(ls.get("y") or 1)

        # GameMap-local scenePos: sum localPositions from the room up to
        # (but not including) Game_Map_Hornet. GetSceneInfo's 2-level form is
        # only correct when the zone parent sits directly under the map root;
        # nested zones (Hang→Cog, Bay_Mansion→Undersea, …) need the full walk.
        scene_pos_x = scene_pos_y = 0.0
        cur = tpid
        depth = 0
        while cur and depth < 16:
            node = transforms.get(cur)
            if not node:
                break
            if tpid_to_name.get(cur) == "Game_Map_Hornet":
                break
            lp = node.get("m_LocalPosition") or {}
            scene_pos_x += float(lp.get("x") or 0)
            scene_pos_y += float(lp.get("y") or 0)
            cur = (node.get("m_Father") or {}).get("m_PathID")
            depth += 1

        sp = sprites[name]
        # Sprite.bounds.size * scene.localScale
        size_x = sp["w_u"] * abs(sx)
        size_y = sp["h_u"] * abs(sy)

        pieces[name] = {
            "name": name,
            "scenePos": (scene_pos_x, scene_pos_y),
            "size": (size_x, size_y),
            "sx": sx,
            "sy": sy,
            "img": sp["img"],
            "w_u_unscaled": sp["w_u"],
            "h_u_unscaled": sp["h_u"],
        }
    return pieces


def scene_to_piece_name(scene: str, pieces: dict[str, dict]) -> str | None:
    parts = scene.split("_")
    fixed = []
    for p in parts:
        if p.isdigit() or re.fullmatch(r"\d+[a-z]?", p):
            fixed.append(p)
        else:
            fixed.append(p[:1].upper() + p[1:])
    cand = "_".join(fixed)
    lower_map = {k.lower(): k for k in pieces}

    def lookup(key: str) -> str | None:
        return key if key in pieces else lower_map.get(key.lower())

    for key in (cand, scene):
        hit = lookup(key)
        if hit:
            return hit
    for suffix in ("_top", "_right", "_left", "_bottom", "_extra"):
        hit = lookup(cand + suffix)
        if hit:
            return hit
    for plen in range(len(parts), 0, -1):
        key = "_".join(fixed[:plen])
        hit = lookup(key)
        if hit:
            return hit
        for suffix in ("_top", "_right", "_left", "_bottom"):
            hit = lookup(key + suffix)
            if hit:
                return hit
    return None


def get_map_position(
    pos_x: float, pos_y: float, scene_w: float, scene_h: float, piece: dict
) -> tuple[float, float]:
    """Exact GameMap.GetMapPosition (scale terms cancel on GameMap root)."""
    sx, sy = piece["size"]
    cx, cy = piece["scenePos"]
    mx = cx - sx / 2.0 + (pos_x / scene_w) * sx
    my = cy - sy / 2.0 + (pos_y / scene_h) * sy
    return mx, my


# ---------------------------------------------------------------------------
# Scene sizes
# ---------------------------------------------------------------------------
def extract_scene_size(scene: str) -> tuple[float, float] | None:
    path = SCENES / f"{scene}.bundle"
    if not path.exists():
        return None
    env = UnityPy.load(str(path))
    best = None
    for obj in env.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        try:
            t = obj.read_typetree()
        except Exception:
            continue
        if "partitionSizeX" not in t:
            continue
        w, h = t.get("width"), t.get("height")
        if isinstance(w, (int, float)) and isinstance(h, (int, float)) and w > 10 and h > 10:
            area = float(w) * float(h)
            if best is None or area > best[2]:
                best = (float(w), float(h), area)
    return (best[0], best[1]) if best else None


def load_scene_sizes(scenes: set[str]) -> dict[str, list[float]]:
    cache_path = CACHE / "scene_sizes.json"
    cached = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    out = {}
    for sc in sorted(scenes):
        if sc in cached:
            out[sc] = cached[sc]
            continue
        sz = extract_scene_size(sc)
        if sz:
            out[sc] = [sz[0], sz[1]]
            cached[sc] = out[sc]
            print(f"  size {sc}: {sz[0]:.0f}x{sz[1]:.0f}")
        else:
            print(f"  size MISSING {sc}")
    cache_path.write_text(json.dumps(cached, indent=2, sort_keys=True))
    mw_path = Path("/tmp/silksongmod-MapWarp-main/data/mapwarp_scene_sizes.json")
    if mw_path.exists():
        mw = {k.lower(): v for k, v in json.loads(mw_path.read_text()).items()}
        for sc in scenes:
            if sc not in out and sc in mw:
                out[sc] = [float(mw[sc][0]), float(mw[sc][1])]
    return out


# ---------------------------------------------------------------------------
# MapGenie
# ---------------------------------------------------------------------------
def lnglat_to_tile_px(lng: float, lat: float, z: int) -> tuple[float, float]:
    n = 2.0**z
    x = (lng + 180.0) / 360.0 * n * 256.0
    lat_r = math.radians(lat)
    y = (
        (1.0 - math.log(math.tan(lat_r) + 1.0 / math.cos(lat_r)) / math.pi)
        / 2.0
        * n
        * 256.0
    )
    return x, y


def tile_px_to_lnglat(px: float, py: float, z: int) -> tuple[float, float]:
    n = 2.0**z
    lng = px / (n * 256.0) * 360.0 - 180.0
    y_norm = py / (n * 256.0)
    lat_r = math.atan(math.sinh(math.pi * (1.0 - 2.0 * y_norm)))
    return lng, math.degrees(lat_r)


def stitch_mapgenie(z: int = MATCH_ZOOM) -> tuple[np.ndarray, int, int]:
    cache = CACHE / f"mapgenie_z{z}.png"
    meta = CACHE / f"mapgenie_z{z}.meta.json"
    tiles_root = ROOT / "public/maps/tiles" / str(z)
    ys = sorted(int(p.name) for p in tiles_root.iterdir() if p.name.isdigit())
    xs = sorted(
        {
            int(p.stem)
            for y in ys
            for p in (tiles_root / str(y)).glob("*.jpg")
        }
    )
    x0, y0 = xs[0], ys[0]
    w, h = (xs[-1] - x0 + 1) * 256, (ys[-1] - y0 + 1) * 256
    if cache.exists() and meta.exists():
        m = json.loads(meta.read_text())
        if m.get("x0") == x0 and m.get("y0") == y0 and m.get("w") == w:
            return cv2.imread(str(cache), cv2.IMREAD_COLOR), x0, y0
    canvas = np.zeros((h, w, 3), dtype=np.uint8)
    for y in ys:
        for x in xs:
            p = tiles_root / str(y) / f"{x}.jpg"
            if not p.exists():
                continue
            tile = cv2.imread(str(p), cv2.IMREAD_COLOR)
            if tile is None:
                continue
            canvas[(y - y0) * 256 : (y - y0 + 1) * 256, (x - x0) * 256 : (x - x0 + 1) * 256] = tile
    cv2.imwrite(str(cache), canvas)
    meta.write_text(json.dumps({"x0": x0, "y0": y0, "w": w, "h": h, "z": z}))
    return canvas, x0, y0


def piece_template(img: Image.Image | None, max_side: int = 160) -> np.ndarray | None:
    if img is None:
        return None
    rgba = np.array(img.convert("RGBA"))
    alpha = rgba[:, :, 3:4].astype(np.float32) / 255.0
    rgb = rgba[:, :, :3].astype(np.float32)
    bg = np.array([20, 18, 30], dtype=np.float32)
    comp = (rgb * alpha + bg * (1 - alpha)).astype(np.uint8)
    bgr = cv2.cvtColor(comp, cv2.COLOR_RGB2BGR)
    h, w = bgr.shape[:2]
    if h < 8 or w < 8:
        return None
    scale = min(1.0, max_side / max(h, w))
    if scale < 1.0:
        bgr = cv2.resize(
            bgr,
            (max(8, int(w * scale)), max(8, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    return bgr


def match_piece(
    canvas: np.ndarray,
    piece: dict,
    seed_px: tuple[float, float] | None,
    radius: int = 1100,
) -> dict | None:
    tmpl = piece_template(piece["img"])
    if tmpl is None:
        return None
    th, tw = tmpl.shape[:2]
    H, W = canvas.shape[:2]
    if seed_px is not None:
        cx, cy = seed_px
        x0 = max(0, int(cx - radius))
        y0 = max(0, int(cy - radius))
        x1 = min(W, int(cx + radius))
        y1 = min(H, int(cy + radius))
        region = canvas[y0:y1, x0:x1]
        off = (x0, y0)
    else:
        region = canvas
        off = (0, 0)
    best = None
    for s in (0.75, 0.9, 1.0, 1.15, 1.35):
        tw2, th2 = max(8, int(tw * s)), max(8, int(th * s))
        if region.shape[0] < th2 or region.shape[1] < tw2:
            continue
        t2 = cv2.resize(tmpl, (tw2, th2), interpolation=cv2.INTER_AREA)
        res = cv2.matchTemplate(region, t2, cv2.TM_CCOEFF_NORMED)
        _mn, max_v, _ml, max_loc = cv2.minMaxLoc(res)
        if best is None or max_v > best["score"]:
            best = {
                "score": float(max_v),
                "px": off[0] + max_loc[0],
                "py": off[1] + max_loc[1],
                "tw": tw2,
                "th": th2,
            }
    return best


def apply_affine(A: np.ndarray, x: float, y: float) -> tuple[float, float]:
    return (
        float(A[0, 0] * x + A[0, 1] * y + A[0, 2]),
        float(A[1, 0] * x + A[1, 1] * y + A[1, 2]),
    )


PREFIX_REGION = [
    ("Bone_East", "Far Fields"),
    ("Tut_", "Moss Grotto"),
    ("Weave_", "Moss Grotto"),
    ("Bonegrave", "The Marrow"),
    ("Bone_", "The Marrow"),
    ("Dock_", "Deep Docks"),
    ("Crawl_", "Wormways"),
    ("Shellwood", "Shellwood"),
    ("Greymoor", "Greymoor"),
    ("Wisp", "Wisp Thicket"),
    ("Shadow_", "Bilewater"),
    ("Peak_", "Mount Fay"),
    ("Bay_", "Saltbreak Manor"),
    ("Coral_", "Sands of Karak"),
    ("Hang_", "High Halls"),
    ("Song_", "The Citadel"),
    ("Under_", "Underworks"),
    ("Slab_", "The Slab"),
    ("Aqueduct", "Putrified Ducts"),
    ("Arborium", "Memorium"),
    ("Clover_", "Verdania"),
    ("Ward_", "Whiteward"),
    ("Cradle_", "The Cradle"),
    ("Cog_", "Cogwork Core"),
    ("Library_", "Whispering Vaults"),
    ("Ant_", "Hunter's March"),
    ("Belltown", "Bellhart"),
    ("Mosstown", "Mosshome"),
    ("Abyss_", "The Abyss"),
    ("Dust_", "Sinner's Road"),
]


def guess_region(piece_name: str) -> str | None:
    for prefix, reg in sorted(PREFIX_REGION, key=lambda x: -len(x[0])):
        if piece_name.startswith(prefix):
            return reg
    return None


def main():
    print("loading pool instances…")
    pools = json.loads((ROOT / "src/pool-instances.json").read_text())["pools"]
    existing_labels = {}
    if OUT_PINS.exists():
        existing_labels = normalize_labels_file(OUT_PINS)
    scenes = {inst["scene"] for info in pools.values() for inst in info["instances"]}
    print(f"  {len(pools)} pools, {len(scenes)} scenes")

    print("loading sprites + GameMap pieces…")
    sprites = load_sprites()
    pieces = load_pieces(sprites)
    print(f"  sprites {len(sprites)}, pieces {len(pieces)}")

    print("loading scene sizes…")
    sizes = load_scene_sizes(scenes)
    print(f"  sizes {len(sizes)}/{len(scenes)}")

    atlas = json.loads((ROOT / "src/mapgenie.json").read_text())
    region_centroids: dict[str, tuple[float, float]] = {}
    by_region: dict[str, list] = defaultdict(list)
    for pin in atlas["pins"]:
        by_region[pin["region"]].append(pin)
    for reg, ps in by_region.items():
        region_centroids[reg] = (
            sum(p["lng"] for p in ps) / len(ps),
            sum(p["lat"] for p in ps) / len(ps),
        )

    print("stitching MapGenie…")
    canvas, tile_x0, tile_y0 = stitch_mapgenie(MATCH_ZOOM)
    H, W = canvas.shape[:2]
    print(f"  canvas {W}x{H}")

    scene_piece: dict[str, str] = {}
    needed = set()
    for sc in scenes:
        pn = scene_to_piece_name(sc, pieces)
        if pn:
            scene_piece[sc] = pn
            needed.add(pn)
        else:
            print(f"  no piece for {sc}")

    # Clear stale match cache — sizes/coords changed
    match_cache_path = CACHE / "piece_matches_v2.json"
    cached = json.loads(match_cache_path.read_text()) if match_cache_path.exists() else {}
    piece_match: dict[str, dict] = {}
    print(f"  matching {len(needed)} pieces…")
    for i, pname in enumerate(sorted(needed)):
        if pname in cached and cached[pname].get("score", 0) >= MIN_MATCH:
            piece_match[pname] = cached[pname]
            continue
        piece = pieces[pname]
        seed = None
        reg = guess_region(pname)
        if reg and reg in region_centroids:
            lng, lat = region_centroids[reg]
            gpx, gpy = lnglat_to_tile_px(lng, lat, MATCH_ZOOM)
            seed = (gpx - tile_x0 * 256, gpy - tile_y0 * 256)
        m = match_piece(canvas, piece, seed)
        if m is None or m["score"] < MIN_MATCH:
            m2 = match_piece(canvas, piece, None)
            if m2 and (m is None or m2["score"] > m["score"]):
                m = m2
        if m:
            piece_match[pname] = m
            cached[pname] = m
            print(f"  [{i+1}/{len(needed)}] {pname}: {m['score']:.3f}")
        else:
            print(f"  [{i+1}/{len(needed)}] {pname}: NO MATCH")
    match_cache_path.write_text(json.dumps(cached, indent=2, sort_keys=True))

    # Anchors: GameMap scenePos (piece center) → matched sprite center lng/lat
    anchors = []
    for pname, m in piece_match.items():
        if m["score"] < MIN_MATCH or m["score"] > 0.995:
            continue
        if m["px"] <= 2 or m["py"] <= 2 or m["px"] + m["tw"] >= W - 2 or m["py"] + m["th"] >= H - 2:
            continue
        piece = pieces[pname]
        cx, cy = piece["scenePos"]
        px = m["px"] + tile_x0 * 256 + m["tw"] / 2
        py = m["py"] + tile_y0 * 256 + m["th"] / 2
        lng, lat = tile_px_to_lnglat(px, py, MATCH_ZOOM)
        anchors.append((pname, m["score"], cx, cy, lng, lat))

    src = np.array([[a[2], a[3]] for a in anchors], dtype=np.float64)
    dst = np.array([[a[4], a[5]] for a in anchors], dtype=np.float64)
    print(f"affine anchors: {len(anchors)}")
    A, mask = cv2.estimateAffine2D(src, dst, method=cv2.LMEDS)
    if A is None:
        raise SystemExit("affine failed")
    pred = np.hstack([src, np.ones((len(src), 1))]) @ A.T
    err = np.sqrt(np.sum((pred - dst) ** 2, axis=1))
    print("affine:\n", A)
    print(
        f"RMSE {float(err.mean()):.5f} median {float(np.median(err)):.5f} "
        f"inliers {int(mask.sum()) if mask is not None else '?'}/{len(anchors)}"
    )

    # Sanity: Tut_02 / Weave_03 centers
    for pname in ("Tut_02", "Weave_03", "Bay_Mansion", "Dock_08", "Peak_04"):
        if pname not in pieces:
            continue
        cx, cy = pieces[pname]["scenePos"]
        lng, lat = apply_affine(A, cx, cy)
        print(f"  center {pname:16} → ({lng:.5f}, {lat:.5f})")

    spots = []
    stats = {"ok": 0, "no_piece": 0, "no_size": 0}
    for pool, info in sorted(pools.items()):
        for i, inst in enumerate(info["instances"]):
            sc = inst["scene"]
            if sc in UNMAPPED_SCENES:
                stats.setdefault("unmapped", 0)
                stats["unmapped"] += 1
                continue
            pname = scene_piece.get(sc)
            sz = sizes.get(sc)
            if not pname or pname not in pieces:
                stats["no_piece"] += 1
                continue
            if not sz:
                stats["no_size"] += 1
                continue
            mx, my = get_map_position(inst["x"], inst["y"], sz[0], sz[1], pieces[pname])
            lng, lat = apply_affine(A, mx, my)
            pin_id = f"{re.sub(r'[^a-z0-9]+', '-', pool.lower()).strip('-')}-{i+1}"
            spots.append(
                {
                    "id": pin_id,
                    "pool": pool,
                    "lng": round(lng, 8),
                    "lat": round(lat, 8),
                    "scene": sc,
                    "piece": pname,
                    "kind": inst.get("kind"),
                    "gamedap": [round(mx, 4), round(my, 4)],
                    "matchScore": round(piece_match.get(pname, {}).get("score", 0), 3),
                }
            )
            stats["ok"] += 1

    slim = [{"id": s["id"], "pool": s["pool"], "lng": s["lng"], "lat": s["lat"]} for s in spots]
    OUT_PINS.write_text(
        json.dumps({"spots": slim, "labels": existing_labels}, indent=2) + "\n"
    )
    (CACHE / "spot-pins-debug.json").write_text(
        json.dumps(
            {"spots": spots, "stats": stats, "rmse": float(err.mean()), "affine": A.tolist()},
            indent=2,
        )
    )
    (CACHE / "gamedap_affine.json").write_text(
        json.dumps({"zoom": MATCH_ZOOM, "affine": A.tolist(), "rmse": float(err.mean())}, indent=2)
    )
    print("stats", stats)
    print(f"wrote {len(slim)} pins → {OUT_PINS}")

    moss = [p for p in atlas["pins"] if p["region"] == "Moss Grotto"]
    print("MapGenie Moss Grotto:", [(p["title"], round(p["lng"], 5), round(p["lat"], 5)) for p in moss])
    for s in spots:
        if s["pool"] in ("Moss", "Moss Weave", "Moss Weave Low", "Lava Marrow Weave", "Moss Crawl"):
            print(
                f"  {s['pool']:22} {s['scene']:12} → lng={s['lng']:.5f} lat={s['lat']:.5f} "
                f"gamedap={s['gamedap']}"
            )


def normalize_labels_file(path: Path) -> dict:
    try:
        raw = json.loads(path.read_text())
        labels = raw.get("labels") if isinstance(raw, dict) else {}
        if not isinstance(labels, dict):
            return {}
        return {k: v for k, v in labels.items() if isinstance(v, str) and v.strip()}
    except Exception:
        return {}


if __name__ == "__main__":
    main()
