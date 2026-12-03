/** Wardrobe phrases are separated by commas, semicolons or newlines. */
export const wardrobeParts = (text: string): string[] =>
  text.split(/[,;\n]/).map(part => part.trim()).filter(Boolean);

const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

export type WardrobePatch = Record<string, string | null>;
export type ComicOutfits = Record<string, string | null>;
export interface GarmentWear {
  off?: boolean;
  fit?: string | null;
  condition?: string | null;
}
export type WardrobeWear = Record<string, GarmentWear>;
export type ComicWear = Record<string, WardrobeWear>;
export const NORMAL_WEAR: GarmentWear = { off: false, fit: null, condition: null };

/** Model replies refer to a wardrobe ID or an exact phrase for a new garment. */
export function parseWardrobeWear(value: unknown): WardrobeWear | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const wear: WardrobeWear = Object.create(null);
  for (const [phrase, raw] of Object.entries(value).slice(0, 16)) {
    const item = key(phrase);
    if (!item || invalidWearText(item) || wardrobeParts(item).length !== 1) continue;
    if (raw === null) {
      wear[item] = NORMAL_WEAR;
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const { off, fit, condition } = raw as GarmentWear;
    const state: GarmentWear = {};
    if (typeof off === 'boolean') state.off = off;
    for (const field of ['fit', 'condition'] as const) {
      const text = field === 'fit' ? fit : condition;
      if (text === null) state[field] = null;
      else if (typeof text === 'string' && text.trim() && text.length <= 100 && !invalidWearText(text)) {
        state[field] = text.trim();
      }
    }
    if (Object.keys(state).length) wear[item] = state;
  }
  return Object.keys(wear).length ? wear : undefined;
}

function invalidWearText(text: string): boolean {
  return text.length > 240 || /[<>@\r\n]/.test(text);
}

export function wardrobeId(phrase: string): string {
  let hash=2166136261;
  for(const char of key(phrase))hash=Math.imul(hash^char.codePointAt(0)!,16777619);
  return 'w'+(hash>>>0).toString(36);
}

export function mergeWardrobeWear(previous?: WardrobeWear, change?: WardrobeWear): WardrobeWear {
  const merged = Object.assign(Object.create(null) as WardrobeWear, previous);
  for (const [item, state] of Object.entries(change ?? {})) merged[item] = { ...merged[item], ...state };
  return merged;
}

/** Resolve IDs at the boundary; the archive retains the canonical garment phrase. */
export function matchWardrobeWear(outfit: string, wear?: WardrobeWear, allowUniqueAlias = false): WardrobeWear {
  const items = wardrobeParts(outfit).map(key);
  return Object.fromEntries(Object.entries(wear ?? {}).flatMap(([ref,state]) => {
    const matches=items.includes(ref)?items.filter(item=>item===ref):items.filter(item=>wardrobeId(item)===ref);
    if (!matches.length && allowUniqueAlias && /^(?:coat|jacket|blazer|shirt|blouse|sweater|cardigan|hoodie|vest|dress|skirt|pants|trousers|jeans|shorts|cape|scarf)$/.test(ref)) {
      // A bare garment type can only identify one unmistakable item in this person's outfit.
      const noun = new RegExp(`\\b${ref}$`);
      matches.push(...items.filter(item => noun.test(item.split(/ with | featuring /,1)[0])));
      if (matches.length === 1 && (Object.hasOwn(wear ?? {},matches[0]) || Object.hasOwn(wear ?? {},wardrobeId(matches[0])))) return [];
    }
    return matches.length===1?[[matches[0],state]]:[];
  }));
}

export function activeWardrobeWear(wear?: WardrobeWear): WardrobeWear {
  return Object.fromEntries(Object.entries(wear ?? {}).flatMap(([item, state]) => {
    const active = Object.fromEntries(Object.entries(state).filter(([, value]) => Boolean(value)));
    return Object.keys(active).length ? [[item, active]] : [];
  }));
}

export function renderWardrobeWear(outfit: string, wear?: WardrobeWear, visible = outfit): string {
  const states = matchWardrobeWear(outfit, wear);
  const visibleItems = wardrobeParts(visible).map(key);
  return wardrobeParts(outfit).flatMap(item => {
    const state = Object.hasOwn(states, key(item)) ? states[key(item)] : undefined;
    return visibleItems.includes(key(item)) && !state?.off ?
      [[item, state?.fit, state?.condition].filter(Boolean).join(' ')] : [];
  }).join(', ');
}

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
