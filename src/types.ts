export type LureId = "Basic" | "Lava" | "Lifeblood";
export type BodyType = "water" | "lava";
export type ItemKind =
  | "reelbug"
  | "junk"
  | "currency"
  | "item"
  | "boss"
  | "special"
  | "empty"
  | "other";

export type Drop = { id: string; pct: number };

export type Item = {
  id: string;
  displayName: string;
  kind: ItemKind;
  behaviour: string | null;
  requiredLure: LureId | null;
  affinityTools: string[];
  disaffinityTools: string[];
};

export type Location = {
  id: string;
  spotName: string;
  mapZone: string;
  mapZoneName: string;
  body: BodyType;
  tables: Partial<Record<LureId, Drop[]>>;
};

export type LureDef = {
  id: LureId;
  displayName: string;
  defaultOwned: boolean;
};

export type ToolDef = {
  id: string;
  displayName: string;
};

export type GameData = {
  meta: {
    reelbugCount: number;
    notes: string[];
    /** Scratch’s board order (item ids). */
    catalogueOrder?: string[];
  };
  lures: LureDef[];
  tools: ToolDef[];
  items: Record<string, Item>;
  locations: Location[];
};

export type PlayerState = {
  ownedLures: Record<LureId, boolean>;
  ownedTools: Record<string, boolean>;
  caught: Record<string, boolean>;
};

export type SpotHit = {
  location: Location;
  lure: LureId;
  pct: number;
  table: Drop[];
};
