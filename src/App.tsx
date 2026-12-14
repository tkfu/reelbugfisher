import { useEffect, useMemo, useState } from "react";
import data from "./gamedata.json";
import { MapsPanel } from "./MapsPanel";
import { poolDisplayName } from "./poolLabels";
import {
  bestSpotsForMissing,
  lavaOnlyReelbugIds,
  lureLabel,
  spotsForFish,
  toolLabel,
} from "./recommend";
import { lureSprite, reelbugSprite, toolSprite, uiSprite } from "./sprites";
import { loadState, saveState } from "./storage";
import type { GameData, LureId, PlayerState, SpotHit } from "./types";

const game = data as GameData;

type Tab = "howto" | "collection" | "guide" | "maps" | "gear";

function pct(n: number) {
  return `${n.toFixed(n >= 10 ? 1 : 2)}%`;
}

function App() {
  const [state, setState] = useState<PlayerState>(() => loadState(game));
  const [tab, setTab] = useState<Tab>("howto");
  const [query, setQuery] = useState("");
  const [selectedFish, setSelectedFish] = useState<string | null>(null);
  const [hideCaught, setHideCaught] = useState(true);
  const [mapFocusFishId, setMapFocusFishId] = useState<string | null>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);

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
  }, []);

  const lavaOnly = useMemo(() => lavaOnlyReelbugIds(game), []);

  const caughtCount = reelbugs.filter((f) => state.caught[f.id]).length;

  const filteredBugs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return reelbugs;
    return reelbugs.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.id.toLowerCase().includes(q),
    );
  }, [query, reelbugs]);

  const guideBugs = useMemo(() => {
    if (!hideCaught) return filteredBugs;
    return filteredBugs.filter((f) => !state.caught[f.id]);
  }, [filteredBugs, hideCaught, state.caught]);

  const missingRows = useMemo(() => bestSpotsForMissing(game, state, 2), [state]);
  const guideFishId = useMemo(() => {
    if (selectedFish) {
      if (!hideCaught || !state.caught[selectedFish]) return selectedFish;
    }
    return (
      guideBugs[0]?.id ??
      missingRows[0]?.fishId ??
      reelbugs.find((f) => !state.caught[f.id])?.id ??
      reelbugs[0]?.id ??
      null
    );
  }, [selectedFish, hideCaught, state.caught, guideBugs, missingRows, reelbugs]);
  const guideSpots = guideFishId ? spotsForFish(game, guideFishId, state) : [];

  function toggleCaught(id: string) {
    setState((s) => ({
      ...s,
      caught: { ...s.caught, [id]: !s.caught[id] },
    }));
  }

  function setLure(id: LureId, owned: boolean) {
    setState((s) => ({
      ...s,
      ownedLures: { ...s.ownedLures, [id]: owned },
    }));
  }

  function setTool(id: string, owned: boolean) {
    setState((s) => ({
      ...s,
      ownedTools: { ...s.ownedTools, [id]: owned },
    }));
  }

  function markAll(caught: boolean) {
    setState((s) => ({
      ...s,
      caught: Object.fromEntries(reelbugs.map((f) => [f.id, caught])),
    }));
  }

  const guideItem = guideFishId ? game.items[guideFishId] : null;

  function lureRequirement(fishId: string): string | null {
    const fish = game.items[fishId];
    if (!fish) return null;
    if (fish.requiredLure) return lureLabel(game, fish.requiredLure);
    if (lavaOnly.has(fishId)) return "Lava Lure";
    return null;
  }

  return (
    <div className={`app${tab === "maps" ? " app-wide" : ""}`}>
      <header className="hero">
        <div className="hero-row">
          {uiSprite("Linecaster") && (
            <img
              className="hero-icon"
              src={uiSprite("Linecaster")}
              alt=""
              width={88}
              height={88}
            />
          )}
          <div>
            <h1 className="brand">
              Reelbug <span>Fisher</span>
            </h1>
            <p className="lede">
              Because Scratch is a lazy asshole.
            </p>
            <div className="progress">
              <span>
                Collection <strong>{caughtCount}</strong> / {reelbugs.length}
              </span>
              <span>
                Lures{" "}
                <strong>
                  {(Object.keys(state.ownedLures) as LureId[]).filter(
                    (id) => state.ownedLures[id],
                  ).length}
                </strong>{" "}
                / {game.lures.length}
              </span>
            </div>
          </div>
        </div>
      </header>

      <div className="shell">
        <nav className="tabs" aria-label="Sections">
          {(
            [
              ["howto", "How to fish"],
              ["guide", "Guide"],
              ["collection", "Collection"],
              ["maps", "Maps"],
              ["gear", "Gear"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`tab${tab === id ? " active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === "howto" && <HowToFish />}

        {tab === "maps" && (
          <MapsPanel
            game={game}
            state={state}
            focusFishId={mapFocusFishId}
            onFocusApplied={() => setMapFocusFishId(null)}
            onOpenGuide={(fishId) => {
              setSelectedFish(fishId);
              setTab("guide");
            }}
          />
        )}

        {tab === "gear" && (
          <section className="panel">
            <h2>Gear</h2>
            <p className="hint">
              Tick what you own. See How to fish for how lures and crest tools
              behave in-game.
            </p>
            <h3 style={{ margin: "0 0 0.55rem", fontSize: "1rem" }}>Lures</h3>
            <div className="item-grid" style={{ marginBottom: "1.1rem" }}>
              {game.lures.map((lure) => (
                <label
                  key={lure.id}
                  className={`item-tile${state.ownedLures[lure.id] ? " on" : ""}`}
                >
                  <span className="item-art">
                    {lureSprite(lure.id) ? (
                      <img src={lureSprite(lure.id)} alt="" />
                    ) : null}
                  </span>
                  <span className="item-copy">
                    <input
                      type="checkbox"
                      checked={!!state.ownedLures[lure.id]}
                      disabled={lure.id === "Basic"}
                      onChange={(e) => setLure(lure.id, e.target.checked)}
                    />
                    {lure.displayName}
                  </span>
                </label>
              ))}
            </div>
            <h3 style={{ margin: "0 0 0.55rem", fontSize: "1rem" }}>Affinity tools</h3>
            <p className="hint" style={{ marginTop: 0 }}>
              These change bite interest after a fish is rolled — they do not
              change which catches can appear.
            </p>
            <div className="item-grid">
              {game.tools.map((tool) => (
                <label
                  key={tool.id}
                  className={`item-tile${state.ownedTools[tool.id] ? " on" : ""}`}
                >
                  <span className="item-art">
                    {toolSprite(tool.id) ? (
                      <img src={toolSprite(tool.id)} alt="" />
                    ) : null}
                  </span>
                  <span className="item-copy">
                    <input
                      type="checkbox"
                      checked={!!state.ownedTools[tool.id]}
                      onChange={(e) => setTool(tool.id, e.target.checked)}
                    />
                    {tool.displayName}
                  </span>
                </label>
              ))}
            </div>
          </section>
        )}

        {tab === "collection" && (
          <section className="panel">
            <h2>Collection</h2>
            <p className="hint">Tap a reelbug when you’ve turned it in to Scratch.</p>
            <div className="toolbar">
              <input
                className="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search reelbugs…"
                aria-label="Search reelbugs"
              />
              <button type="button" className="ghost" onClick={() => markAll(true)}>
                Mark all
              </button>
              <button type="button" className="ghost" onClick={() => markAll(false)}>
                Clear
              </button>
            </div>
            <div className="collection">
              {filteredBugs.map((fish) => {
                const caught = !!state.caught[fish.id];
                const art = reelbugSprite(fish.id);
                const lureNote = lureRequirement(fish.id);
                return (
                  <button
                    key={fish.id}
                    type="button"
                    className={`fish-card${caught ? " caught" : ""}`}
                    onClick={() => toggleCaught(fish.id)}
                    aria-pressed={caught}
                  >
                    <span className={`fish-art${caught ? "" : " missing"}`}>
                      {art ? <img src={art} alt="" /> : null}
                    </span>
                    <span className="name">{fish.displayName}</span>
                    <span className="meta">
                      {caught ? "Caught" : "Missing"}
                      {lureNote ? ` · ${lureNote}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {tab === "guide" && (
          <section className="panel">
            <h2>Catch guide</h2>
            <p className="hint">
              Recommendations use only the lures you own. Water spots ignore Lava
              lure; lava spots need Lava lure.
            </p>
            <div className="guide-layout">
              <div>
                <div className="toolbar" style={{ marginBottom: "0.55rem" }}>
                  <input
                    className="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter fish…"
                    aria-label="Filter fish"
                  />
                  <label className="map-check">
                    <input
                      type="checkbox"
                      checked={hideCaught}
                      onChange={(e) => setHideCaught(e.target.checked)}
                    />
                    Hide caught
                  </label>
                </div>
                <div className="fish-list" role="listbox" aria-label="Reelbugs">
                  {guideBugs.map((fish) => {
                    const art = reelbugSprite(fish.id);
                    const lureNote = lureRequirement(fish.id);
                    return (
                      <button
                        key={fish.id}
                        type="button"
                        role="option"
                        aria-selected={guideFishId === fish.id}
                        className={`${guideFishId === fish.id ? "active" : ""}${state.caught[fish.id] ? " caught" : ""}`}
                        onClick={() => setSelectedFish(fish.id)}
                      >
                        <span className="fish-list-art">
                          {art ? <img src={art} alt="" /> : null}
                        </span>
                        <span className="fish-list-copy">
                          <span>{fish.displayName}</span>
                          {lureNote && (
                            <span className="fish-list-lure">{lureNote}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                  {guideBugs.length === 0 && (
                    <p className="empty">No fish match these filters.</p>
                  )}
                </div>
              </div>

              <div>
                {guideItem && (
                  <>
                    <div className="guide-hero">
                      <span className="guide-hero-art">
                        {reelbugSprite(guideItem.id) ? (
                          <img src={reelbugSprite(guideItem.id)} alt="" />
                        ) : null}
                      </span>
                      <div className="spot-head" style={{ marginBottom: 0, flex: 1 }}>
                        <div>
                          <div className="place" style={{ fontSize: "1.35rem" }}>
                            {guideItem.displayName}
                          </div>
                          <div
                            className="sub"
                            style={{ color: "var(--muted)", fontSize: "0.9rem" }}
                          >
                            {state.caught[guideItem.id]
                              ? "Already caught"
                              : "Still needed"}
                            {lureRequirement(guideItem.id)
                              ? ` · ${lureRequirement(guideItem.id)}`
                              : ""}
                          </div>
                        </div>
                        <div className="guide-hero-actions">
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => toggleCaught(guideItem.id)}
                          >
                            {state.caught[guideItem.id] ? "Unmark" : "Mark caught"}
                          </button>
                          {guideSpots.length > 0 && (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => {
                                setMapFocusFishId(guideItem.id);
                                setTab("maps");
                              }}
                            >
                              Show on map
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <AffinityNote item={guideItem} state={state} />

                    {guideSpots.length === 0 ? (
                      <p className="empty">
                        No spots available with your current lures
                        {(() => {
                          const need = lureRequirement(guideItem.id);
                          if (!need) return "";
                          const owned =
                            (guideItem.requiredLure &&
                              state.ownedLures[guideItem.requiredLure]) ||
                            (lavaOnly.has(guideItem.id) && state.ownedLures.Lava);
                          return owned ? "" : ` — you need the ${need}`;
                        })()}
                        .
                      </p>
                    ) : (
                      <div className="spot-list">
                        {guideSpots.map((hit) => (
                          <SpotCard key={`${hit.location.id}-${hit.lure}`} hit={hit} fishId={guideItem.id} />
                        ))}
                      </div>
                    )}
                  </>
                )}

                {missingRows.length > 0 && (
                  <div style={{ marginTop: "1.5rem" }}>
                    <h3 style={{ fontFamily: "var(--font-display)", fontSize: "1.1rem", margin: "0 0 0.55rem" }}>
                      Missing overview
                    </h3>
                    <div className="spot-list">
                      {missingRows.slice(0, 12).map(({ fishId, spots }) => {
                        const fish = game.items[fishId];
                        const best = spots[0];
                        const art = reelbugSprite(fishId);
                        const lureNote = lureRequirement(fishId);
                        return (
                          <button
                            key={fishId}
                            type="button"
                            className="spot spot-row"
                            style={{ textAlign: "left", width: "100%" }}
                            onClick={() => {
                              setSelectedFish(fishId);
                              setQuery("");
                            }}
                          >
                            <span className="spot-thumb">
                              {art ? <img src={art} alt="" /> : null}
                            </span>
                            <span className="spot-row-copy">
                              <div className="spot-head">
                                <span className="place">
                                  {fish.displayName}
                                  {lureNote ? (
                                    <span className="lure-tag"> · {lureNote}</span>
                                  ) : null}
                                </span>
                                <span className="pct">{pct(best.pct)}</span>
                              </div>
                              <div className="sub">
                                {poolDisplayName(
                                  best.location.id,
                                  best.location,
                                )}{" "}
                                · {lureLabel(game, best.lure)}
                              </div>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

      </div>
    </div>
  );
}

function HowToFish() {
  return (
    <section className="panel howto">
      <h2>How fishing works</h2>
      <p className="hint">
        Because Team Cherry didn't give us instructions.
      </p>

      <div className="howto-grid">
        <article className="howto-card">
          <h3>Getting started</h3>
          {uiSprite("Linecaster") && (
            <img
              className="howto-icon"
              src={uiSprite("Linecaster")}
              alt="Linecaster"
            />
          )}
          <ol>
            <li>
              Find <strong>Saltservant Scratch</strong> in Saltbreak Manor and accept
              his wish — he gives you the <strong>Linecaster</strong>, a starter
              lure, and a net.
            </li>
            <li>
              Rest at a bench, equip the Linecaster, then cast into
              any body of water.
            </li>
            <li>
              Wait for a strong tug, then mash your Silk Skill button to reel in.
              Bring catches back to Scratch to catalogue them.
            </li>
          </ol>
        </article>

        <article className="howto-card">
          <h3>Lures</h3>
          <p>
            Swap lures from the inventory while sitting on a bench (with the
            Linecaster selected).
          </p>
          <div className="howto-lures">
            {(
              [
                ["Basic", "Linecaster Lure", "Everyday water lure. Use it anywhere that isn’t lava."],
                ["Lava", "Lava Lure", "Required for lava lakes. Does not work in normal water. Unlocked after turning in 22 unique reelbugs."],
                ["Lifeblood", "Lifeblood Lure", "Only attracts plasmium-tagged fish. Places you can use it are blue on the map."],
              ] as const
            ).map(([id, name, blurb]) => (
              <div key={id} className="howto-lure">
                {lureSprite(id) && <img src={lureSprite(id)} alt="" />}
                <div>
                  <strong>{name}</strong>
                  <p>{blurb}</p>
                </div>
              </div>
            ))}
          </div>
        </article>

        <article className="howto-card">
          <h3>What you can catch</h3>
          <ul>
            <li>
              Each fishing spot has its own mix of reelbugs, junk, rosaries, and
              the odd special item.
            </li>
            <li>
              Lifeblood (Locket) only lands Plasmium-tagged fish — other rolls are
              discarded, so nibbles can take a while. Use the Lava Lure in lava.
            </li>
            <li>
              There are <strong>60</strong> unique reelbugs to catalogue. Catching
              them all earns a memento from Scratch.
            </li>
          </ul>
        </article>

        <article className="howto-card">
          <h3>How full a spot is</h3>
          <ul>
            <li>
              Every body of water has a limited number of bites. That stock is
              randomized when you sit on a bench (and when a hole is fully empty
              and you room-reload).
            </li>
            <li>
              Bigger water means more fish in total — the game scales the count
              off the width of the surface, then rolls a low / medium / high
              density.
            </li>
            <li>
              Each successful catch reduces the remaining stock by one. As it runs low,
              waits between nibbles get longer. Once you’ve fished everything,
              you’ll stop getting nibbles until the spot restocks.
            </li>
            <li>
              Bombs or lightning hitting the water also scare off a chunk of the
              remaining stock (open ocean is immune).
            </li>
          </ul>
        </article>

        <article className="howto-card">
          <h3>Crest tools (optional)</h3>
          <p>
            A few tools on your crest can make certain reelbugs bite more eagerly —
            or scare one species off. They don’t change the drop tables; they just 
            make it faster (or slower, in the case of the Purity Wreath for catching
            Scradlug) to get a nibble.
          </p>
          <ul>
            <li>
              Examples: <strong>Deep Pearl</strong>, <strong>Memory Crystal</strong>,{" "}
              <strong>Weavelight</strong>, <strong>Druid’s Eye</strong>,{" "}
              <strong>Volt Filament</strong>.
            </li>
            <li>
              <strong>Wreath of Purity</strong> puts off Scradlug — unequip it if
              you’re hunting that one.
            </li>
          </ul>
        </article>

        <article className="howto-card">
          <h3>Using this tracker</h3>
          <ul>
            <li>
              Mark the <strong>lures and tools you own</strong> under Gear.
            </li>
            <li>
              Tick off reelbugs in <strong>Collection</strong> as you turn them in.
            </li>
            <li>
              Use <strong>Guide</strong> to see the best spots for whatever you’re
              still missing.
            </li>
          </ul>
        </article>
      </div>
    </section>
  );
}

function AffinityNote({
  item,
  state,
}: {
  item: GameData["items"][string];
  state: PlayerState;
}) {
  const bits: string[] = [];
  for (const t of item.affinityTools) {
    const own = state.ownedTools[t];
    bits.push(
      own
        ? `${toolLabel(game, t)} owned (faster interest)`
        : `${toolLabel(game, t)} affinity — equip if you have it`,
    );
  }
  for (const t of item.disaffinityTools) {
    const own = state.ownedTools[t];
    bits.push(
      own
        ? `Unequip ${toolLabel(game, t)} — it repels this catch`
        : `${toolLabel(game, t)} repels this catch if equipped`,
    );
  }
  if (bits.length === 0) return null;
  return (
    <div className="affinity">
      {bits.map((b) => (
        <div key={b}>
          <strong>Affinity:</strong> {b}
        </div>
      ))}
    </div>
  );
}

function SpotCard({ hit, fishId }: { hit: SpotHit; fishId: string }) {
  const place = poolDisplayName(hit.location.id, hit.location);
  return (
    <article className="spot">
      <div className="spot-head">
        <span className="place">{place}</span>
        <span className="pct">{pct(hit.pct)}</span>
      </div>
      <div className="sub">
        <span className="inline-lure">
          {lureSprite(hit.lure) && (
            <img src={lureSprite(hit.lure)} alt="" />
          )}
          {lureLabel(game, hit.lure)}
        </span>
        {hit.location.body === "lava" ? " · lava" : ""}
      </div>
      <div className="drops">
        {hit.table.map((d) => {
          const item = game.items[d.id];
          const isJunk = item?.kind === "junk" || d.id === "Junk";
          const art = reelbugSprite(d.id);
          return (
            <span
              key={d.id}
              className={`drop${d.id === fishId ? " hit" : ""}${isJunk ? " junk" : ""}`}
            >
              {art && <img src={art} alt="" />}
              {item?.displayName ?? d.id} {pct(d.pct)}
            </span>
          );
        })}
      </div>
    </article>
  );
}

export default App;
