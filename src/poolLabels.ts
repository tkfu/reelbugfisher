import committedPins from "./spot-pins.json";
import type { Location } from "./types";

const labels = (committedPins as { labels?: Record<string, string> }).labels ?? {};

/** Polished table name from spot-pins.json, else the game spot name. */
export function poolDisplayName(
  poolId: string,
  loc?: Pick<Location, "spotName"> | null,
): string {
  return labels[poolId] || loc?.spotName || poolId;
}

export function allPoolLabels(): Record<string, string> {
  return { ...labels };
}
