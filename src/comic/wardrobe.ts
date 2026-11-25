/** Wardrobe phrases are separated by commas, semicolons or newlines. */
export const wardrobeParts = (text: string): string[] =>
  text.split(/[,;\n]/).map(part => part.trim()).filter(Boolean);

const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

export type WardrobePatch = Record<string, string | null>;
export type ComicOutfits = Record<string, string | null>;

export function parseWardrobePatch(value: unknown): WardrobePatch | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 16 || entries.some(([from, to]) =>
    !from.trim() || (to !== null && (typeof to !== 'string' || !to.trim())))) return;
  return Object.fromEntries(entries) as WardrobePatch;
}

/** Exact matching protects the rest of the outfit and rejects stale/ambiguous edits. */
export function patchWardrobe(outfit: string, patch: WardrobePatch): string | undefined {
  const pieces = wardrobeParts(outfit);
  const updates = new Map<number, string | null>();
  for (const [from, to] of Object.entries(patch)) {
    const index = pieces.findIndex(piece => key(piece) === key(from));
    if (index < 0 || updates.has(index) || pieces.findLastIndex(piece => key(piece) === key(from)) !== index) return;
    updates.set(index, to);
  }
  return pieces.map((piece, index) => updates.has(index) ? updates.get(index) : piece).filter(Boolean).join(', ');
}

/** A panel selects existing facts. A stale selection falls back to normal crop handling. */
export function selectWardrobe(outfit: string, view: string): string | undefined {
  const available = wardrobeParts(outfit);
  const selected = new Set(wardrobeParts(view).map(key));
  if ([...selected].some(part => !available.some(piece => key(piece) === part))) return;
  return available.filter(piece => selected.has(key(piece))).join(', ');
}
