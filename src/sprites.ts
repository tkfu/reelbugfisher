import manifest from "./sprites.json";

type SpriteManifest = {
  reelbugs: Record<string, string>;
  lures: Record<string, string>;
  tools: Record<string, string>;
  ui: Record<string, string>;
};

const sprites = manifest as SpriteManifest;
const base = import.meta.env.BASE_URL;

function assetUrl(path: string | undefined): string | undefined {
  if (!path) return undefined;
  return `${base}${path.replace(/^\//, "")}`;
}

export function reelbugSprite(id: string): string | undefined {
  return assetUrl(sprites.reelbugs[id]);
}

export function lureSprite(id: string): string | undefined {
  return assetUrl(sprites.lures[id]);
}

export function toolSprite(id: string): string | undefined {
  return assetUrl(sprites.tools[id]);
}

export function uiSprite(id: string): string | undefined {
  return assetUrl(sprites.ui[id]);
}
