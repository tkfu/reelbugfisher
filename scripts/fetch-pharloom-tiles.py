#!/usr/bin/env python3
"""Download the Pharloom map tile pyramid (z8–z14) for local hosting."""
from __future__ import annotations

import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "maps" / "tiles"
BASE = "https://tiles.mapgenie.io/games/hollow-knight-silksong/pharloom/v3-dlc"
# Inclusive ranges from MapGenie's tile_sets.bounds for v3-dlc
BOUNDS = {
    8: ((127, 127), (127, 127)),
    9: ((254, 255), (254, 255)),
    10: ((509, 511), (509, 510)),
    11: ((1018, 1023), (1019, 1021)),
    12: ((2036, 2046), (2038, 2042)),
    13: ((4072, 4092), (4076, 4085)),
    14: ((8145, 8185), (8152, 8171)),
}


def jobs() -> list[tuple[int, int, int]]:
    out: list[tuple[int, int, int]] = []
    for z, ((xmin, xmax), (ymin, ymax)) in BOUNDS.items():
        for y in range(ymin, ymax + 1):
            for x in range(xmin, xmax + 1):
                out.append((z, y, x))
    return out


def fetch_one(z: int, y: int, x: int) -> tuple[str, int]:
    dest = OUT / str(z) / str(y) / f"{x}.jpg"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return ("skip", dest.stat().st_size)
    url = f"{BASE}/{z}/{y}/{x}.jpg"
    req = Request(
        url,
        headers={
            "User-Agent": "reelbugfisher/0.1 (local map cache)",
            "Referer": "https://mapgenie.io/hollow-knight-silksong/maps/pharloom",
        },
    )
    try:
        with urlopen(req, timeout=30) as resp:
            data = resp.read()
    except HTTPError as exc:
        # Rectangular zoom bounds include empty ocean; those tiles 403.
        if exc.code in (403, 404):
            return ("empty", 0)
        raise
    if not data:
        return ("empty", 0)
    dest.write_bytes(data)
    return ("ok", len(data))


def main() -> int:
    todo = jobs()
    print(f"tiles {len(todo)} -> {OUT}")
    ok = skip = empty = fail = 0
    bytes_ok = 0
    with ThreadPoolExecutor(max_workers=12) as pool:
        futs = {pool.submit(fetch_one, z, y, x): (z, y, x) for z, y, x in todo}
        for i, fut in enumerate(as_completed(futs), 1):
            z, y, x = futs[fut]
            try:
                status, n = fut.result()
            except Exception as exc:
                fail += 1
                print(f"fail {z}/{y}/{x} {exc}")
                continue
            if status == "skip":
                skip += 1
            elif status == "ok":
                ok += 1
                bytes_ok += n
            elif status == "empty":
                empty += 1
            else:
                fail += 1
            if i % 200 == 0 or i == len(todo):
                print(f"  {i}/{len(todo)} ok={ok} skip={skip} empty={empty} fail={fail}")
    print(
        f"done ok={ok} skip={skip} empty={empty} fail={fail} downloaded={bytes_ok} bytes"
    )
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
