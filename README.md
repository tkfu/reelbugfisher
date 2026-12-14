# Reelbug Fisher

Static tracker and cast guide for Hollow Knight: Silksong reelbugs (Linecaster / Sea of Sorrow).

## Features

- Player-facing primer on how Linecaster fishing works
- In-game sprites for reelbugs, lures, Linecaster, and affinity tools
- Mark owned lures and affinity tools
- Track the 60-reelbug collection
- Recommend spots for missing fish using only usable owned lures
- Browse pools by in-game map area names
- Maps tab: pan/zoom Pharloom map with fishing-spot pins

Progress is stored in `localStorage`. Sprites live under `public/sprites/`; map tiles under `public/maps/tiles/`.

Refresh the local tile pyramid with `npm run fetch-tiles`.

## Develop

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## GitHub Pages

Source lives on `master`. The static site is built locally and pushed to the `gh-pages` branch:

```bash
npm run deploy
```

Site: https://tkfu.github.io/reelbugfisher/

In the repo Settings → Pages, set source to **Deploy from a branch**, branch **gh-pages** / **/ (root)**.

Catch tables come from datamined `ReelbugGroup` weights (normalized, junk included).
