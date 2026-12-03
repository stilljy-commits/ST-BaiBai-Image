import { shallowRef } from 'vue';
import { cleanTargetText, maskStreamStorySource } from './clean';
import { getContext, isAiStoryMessage, type STMessage } from '@/st/context';
import { applyMessageText } from '@/st/messageEdit';
import type { CharTagEntry } from '@/state/charTags';
import { activeWardrobeWear, matchWardrobeWear, mergeWardrobeWear, parseWardrobeWear, wardrobeId, wardrobeParts, type ComicOutfits, type ComicWear, type WardrobeWear } from '@/comic/wardrobe';

export const VISUAL_EXTRA = 'bbiVisualArchive';
const VISUAL_LOCKS_META = 'bbiVisualLocks';
export const VISUAL_LOOK_FIELDS = ['hair', 'eyes', 'skin', 'body', 'extra', 'makeup'] as const;
export type VisualLookField = typeof VISUAL_LOOK_FIELDS[number];
type VisualTextField = VisualLookField | 'outfit';
export type VisualFields = Partial<Record<VisualTextField, string | null>> & { wear?: WardrobeWear };
export type VisualChanges = Record<string, VisualFields>;
export type OutfitLocks = Record<string, string>;
export type AppearanceLocks = Record<string, Partial<Record<VisualLookField, string>>>;
type AppearanceLockChanges = Record<string, Partial<Record<VisualLookField, string | null>>>;
interface LockedOutfit { configuration: string; wear: WardrobeWear }
interface VisualChatLocks {
  v: 1;
  outfits?: Record<string, LockedOutfit | null>;
  appearance?: AppearanceLockChanges;
}
export const VISUAL_FIELDS = ['outfit', ...VISUAL_LOOK_FIELDS] as const;
export interface VisualState { facts: string; changes: VisualChanges; complete?: false }

export function resolveVisualValue(field: VisualTextField, current?: VisualFields, fixed?: VisualFields): string {
  return current?.[field] ?? fixed?.[field] ?? '';
}

/** Archive metadata is optional. Incomplete metadata must never invalidate an image. */
export function parseVisualState(value: unknown): VisualState | undefined {
  if (!value || typeof value !== 'object') return;
  const state = value as Record<string, unknown>;
  if (!state.changes || typeof state.changes !== 'object' || Array.isArray(state.changes)) return;
  const changes = Object.create(null) as VisualChanges;
  let valid = true;
  for (const [name, look] of Object.entries(state.changes)) {
    if (!name || !look || typeof look !== 'object' || Array.isArray(look)) { valid = false; continue; }
    const fields: VisualFields = {};
    for (const [key, value] of Object.entries(look)) {
      if (key === 'wear') {
        const wear = parseWardrobeWear(value);
        if (wear) fields.wear = wear;
        continue;
      }
      if (!VISUAL_FIELDS.some(field => field === key) || (value !== null && typeof value !== 'string')) { valid = false; continue; }
      fields[key as VisualTextField] = value === null ? null : value.trim();
    }
    if (Object.keys(fields).length) changes[name] = fields;
  }
  const facts = typeof state.facts === 'string' ? state.facts.trim() : '';
  if (valid && state.complete === true && facts) return { facts, changes };
  if (Object.keys(changes).length) return { facts: '', changes, complete: false };
}

export function archivedOutfits(changes?: VisualChanges): ComicOutfits {
  return Object.fromEntries(Object.entries(changes ?? {}).flatMap(([name, fields]) =>
    fields.outfit !== undefined ? [[name, fields.outfit]] : []));
}

export function archivedWear(changes?: VisualChanges): ComicWear {
  return Object.fromEntries(Object.entries(changes ?? {}).flatMap(([name, fields]) =>
    fields.wear ? [[name, fields.wear]] : []));
}

/** Standard and simple analysis only add wardrobe data to their existing prompts. */
export function wardrobeChanges(changes?: VisualChanges): VisualChanges {
  return Object.fromEntries(Object.entries(changes ?? {}).flatMap(([name, { outfit, wear }]) =>
    outfit !== undefined || wear ? [[name, { ...(outfit !== undefined ? { outfit } : {}), ...(wear ? { wear } : {}) }]] : []));
}

export function wardrobeReferences(changes: VisualChanges, entries: readonly CharTagEntry[], text: string): VisualChanges {
  const known = wardrobeChanges(changes);
  const fixed = Object.fromEntries(entries.filter(entry => entry.fields.outfit).map(entry => [entry.name, entry.fields.outfit]));
  const names = [...new Set([...Object.keys(known), ...Object.keys(fixed)])];
  const mentioned = names.filter(name => text.includes(name));
  const selected = mentioned.length || names.length !== 1 ? mentioned : names;
  return Object.fromEntries(selected.map(name => [name, { ...known[name], outfit: known[name]?.outfit ?? fixed[name] }]));
}
export interface VisualPoint extends VisualState { end: number; hash: string }
interface VisualBranch {
  basis: string;
  points: VisualPoint[];
  manual?: { hash: string; end: number; changes: VisualChanges; outfitLocks?: Record<string, string | null>; appearanceLocks?: AppearanceLockChanges };
}
interface VisualReceipt { v: 1; branches: Record<string, VisualBranch> }

const EMPTY_BASIS = 'start';
const EXTRA_TAGS = ['bbi_image', 'summary', 'action', 'UpdateVariable', 'JSONPatch', 'Analysis', 'statusplaceholder', 'CONTEXT_options', 'CONTEXT_conception', 'thought'];
export const visualArchiveRevision = shallowRef(0);
const prepared = new WeakMap<STMessage, { source: string; key: string; text: string; hash: string }>();

export function visualStory(text: string, stripTags: string[]): string {
  const tags = [...new Set([...stripTags, ...EXTRA_TAGS])];
  return cleanTargetText(maskStreamStorySource(text, tags), tags);
}

function signature(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}.${(hash >>> 0).toString(36)}`;
}

function preparedStory(message: STMessage, tags: string[], key: string) {
  const previous = prepared.get(message);
  if (previous?.source === message.mes && previous.key === key) return previous;
  const text = visualStory(message.mes, tags);
  const value = { source: message.mes, key, text, hash: signature(text) };
  prepared.set(message, value);
  return value;
}

function activeSwipe(message: STMessage): number | null {
  return Array.isArray(message.swipes) ? message.swipe_id ?? 0 : null;
}

function receipt(extra: STMessage['extra']): VisualReceipt | undefined {
  const value = extra?.[VISUAL_EXTRA] as VisualReceipt | undefined;
  return value?.v === 1 && value.branches && typeof value.branches === 'object' ? value : undefined;
}

function branchOf(message: STMessage): VisualBranch | undefined {
  const swipe = activeSwipe(message);
  return receipt(message.extra)?.branches[String(swipe ?? 0)] ??
    (swipe === null ? undefined : receipt(message.swipe_info?.[swipe]?.extra)?.branches[String(swipe)]);
}

function chatLocks(chat: STMessage[]): VisualChatLocks | undefined {
  const context = getContext();
  if (context?.chat !== chat) return;
  const saved = context.chatMetadata?.[VISUAL_LOCKS_META] as VisualChatLocks | undefined;
  return saved?.v === 1 ? saved : undefined;
}

export function mergeVisualChanges(...sources: (VisualChanges | undefined)[]): VisualChanges {
  const merged = Object.create(null) as VisualChanges;
  for (const source of sources) for (const [name, fields] of Object.entries(source ?? {})) {
    const previous = merged[name];
    const next = { ...previous, ...fields };
    if (previous?.wear || fields.wear) {
      const priorWear = fields.outfit !== undefined ? matchWardrobeWear(fields.outfit ?? '', previous?.wear) : previous?.wear;
      next.wear = mergeWardrobeWear(priorWear, fields.wear);
    }
    merged[name] = next;
  }
  return merged;
}

export function visualPoint(source: string, changes: VisualChanges, facts: string, complete = true): VisualPoint {
  return { end: source.length, hash: signature(source), changes, facts, ...(complete ? {} : { complete: false }) };
}

/** A sparse image list can still update looks without consuming unchecked prose. */
export function visualPointsForImages(
  source: string, tags: string[], images: readonly { sourceLine: number; stateSourceLine?: number; visualState?: VisualState }[], covered = true,
  floorEnd?: VisualState,
): VisualPoint[] {
  const lines = source.split(/\r\n|\r|\n/);
  const points = new Map<number, VisualPoint>();
  const stateLine = (image: (typeof images)[number]) => image.stateSourceLine ?? image.sourceLine;
  const records = floorEnd ? [...images, { sourceLine: lines.length - 1, visualState: floorEnd }] : [...images];
  for (const image of records.sort((a, b) => stateLine(a) - stateLine(b))) {
    const state = image.visualState;
    covered &&= !!state && state.complete !== false;
    if (!state) continue;
    const prefix = visualStory(lines.slice(0, stateLine(image) + 1).join('\n'), tags);
    if (!prefix) continue;
    const previous = points.get(prefix.length);
    points.set(prefix.length, visualPoint(prefix, mergeVisualChanges(previous?.changes, state.changes), state.facts, covered));
  }
  return [...points.values()];
}

/** Replay checked paragraphs and preserve every unchecked gap since tracking began. */
export function readVisualArchive(chat: STMessage[], before: number, tags: string[], through?: number,
  options: { includeLocks?: boolean; includePending?: boolean } = {},
) {
  let basis = EMPTY_BASIS;
  let changes: VisualChanges = {};
  const outfitLocks: OutfitLocks = Object.create(null);
  const appearanceLocks: AppearanceLocks = Object.create(null);
  const savedLocks = options.includeLocks === false ? undefined : chatLocks(chat);
  let facts = '';
  let pending: string[] = [];
  let legacy = '';
  let tracked = false;
  const currentPoints: VisualPoint[] = [];
  const sources: Record<string, number> = Object.create(null);
  const key = JSON.stringify([...new Set([...tags, ...EXTRA_TAGS])].sort());
  for (let floor = 0; floor < chat.length && (floor < before || floor === before && through !== undefined); floor++) {
    const message = chat[floor];
    if (!isAiStoryMessage(message)) continue;
    const { text, hash } = preparedStory(message, tags, key);
    if (!text) continue;
    const branch = branchOf(message);
    const limit = floor === before ? Math.min(text.length, through!) : text.length;
    const points = branch?.basis === basis && Array.isArray(branch.points) ? branch.points : [];
    const manual = branch?.manual;
    if (!tracked && (branch || receipt(message.extra) || message.swipe_info?.some(info => receipt(info.extra)))) {
      tracked = true;
      if (legacy) pending.push(legacy);
    }
    let end = 0, coveredEnd = 0;
    for (const point of points) {
      if (!point || !Number.isInteger(point.end) || point.end > limit) break;
      if (point.end <= end || point.hash !== signature(text.slice(0, point.end)) ||
          !point.changes || typeof point.changes !== 'object') break;
      const accepted = withoutLockedVisualChanges(point.changes, outfitLocks, appearanceLocks);
      changes = mergeVisualChanges(changes, accepted);
      for (const name of Object.keys(accepted)) sources[name] = floor;
      if (point.complete !== false) {
        facts = point.facts || facts;
        coveredEnd = point.end;
      }
      end = point.end;
      if (floor === before) currentPoints.push(point);
    }
    if (manual && manual.end <= limit && manual.hash === signature(text.slice(0, manual.end))) {
      changes = mergeVisualChanges(changes, manual.changes);
      for (const [name, value] of Object.entries(options.includeLocks === false ? {} : manual.outfitLocks ?? {})) {
        if (Object.hasOwn(savedLocks?.outfits ?? {}, name)) continue;
        if (value === null) delete outfitLocks[name];
        else if (typeof value === 'string') outfitLocks[name] = value;
        sources[name] = floor;
      }
      if (options.includeLocks !== false) {
        for (const [name, values] of Object.entries(manual.appearanceLocks ?? {})) {
          if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
          const locks = { ...appearanceLocks[name] };
          for (const field of VISUAL_LOOK_FIELDS) {
            if (Object.hasOwn(savedLocks?.appearance?.[name] ?? {}, field)) continue;
            const value = values[field];
            if (value === null) delete locks[field];
            else if (typeof value === 'string' && value.trim()) locks[field] = value;
          }
          if (Object.keys(locks).length) appearanceLocks[name] = locks;
          else delete appearanceLocks[name];
          sources[name] = floor;
        }
      }
      for (const name of Object.keys(manual.changes)) sources[name] = floor;
    }
    if (options.includePending !== false) {
      if (tracked) {
        if (coveredEnd) pending = [];
        const tail = text.slice(coveredEnd, limit).trim();
        if (tail) pending.push(tail);
      } else legacy = text.slice(0, limit);
    }
    if (floor < before) basis = signature(`${basis}|${activeSwipe(message) ?? 0}|${hash}`);
  }
  // Locks follow the chat, even when the host rewrites or replaces a message.
  if (savedLocks) changes = Object.assign(Object.create(null), changes);
  for (const [name, lock] of Object.entries(savedLocks?.outfits ?? {})) {
    if (!lock || typeof lock.configuration !== 'string') continue;
    outfitLocks[name] = lock.configuration;
    changes[name] = { ...changes[name], outfit: lock.configuration, wear: mergeWardrobeWear(
      matchWardrobeWear(lock.configuration, parseWardrobeWear(lock.wear)),
      matchWardrobeWear(lock.configuration, changes[name]?.wear),
    ) };
  }
  for (const [name, fields] of Object.entries(savedLocks?.appearance ?? {})) {
    if (!fields || typeof fields !== 'object') continue;
    const pins = Object.fromEntries(VISUAL_LOOK_FIELDS.flatMap(field => {
      const value = fields[field];
      return typeof value === 'string' && value.trim() ? [[field, value]] : [];
    }));
    if (!Object.keys(pins).length) continue;
    appearanceLocks[name] = { ...appearanceLocks[name], ...pins };
    changes[name] = { ...changes[name], ...pins };
  }
  return { basis, changes, outfitLocks, appearanceLocks, facts, pending: tracked ? pending.join('\n\n') : legacy, sources, points: currentPoints };
}

export function withoutLockedVisualChanges(changes: VisualChanges, outfitLocks: OutfitLocks, appearanceLocks: AppearanceLocks = {}): VisualChanges {
  if (!Object.keys(outfitLocks).length && !Object.keys(appearanceLocks).length) return changes;
  return Object.fromEntries(Object.entries(changes).flatMap(([name, fields]) => {
    const rest = { ...fields };
    if (Object.hasOwn(outfitLocks, name)) delete rest.outfit;
    if (Object.hasOwn(appearanceLocks, name)) {
      for (const field of VISUAL_LOOK_FIELDS) if (Object.hasOwn(appearanceLocks[name], field)) delete rest[field];
    }
    return Object.keys(rest).length ? [[name, rest]] : [];
  }));
}

export function isAppearanceFieldLocked(locks: AppearanceLocks, name: string, field: string): boolean {
  return Object.hasOwn(locks,name) && Object.hasOwn(locks[name],field);
}

export function visualLockNote(outfits: OutfitLocks, appearance: AppearanceLocks): string {
  const clothes = Object.keys(outfits).length
    ? `【本聊天锁定衣着】${JSON.stringify(outfits)}。固定衣物款式；穿脱、穿法和破损仍按正文报告 wear。按画格取可见部位。` : '';
  const looks = Object.keys(appearance).length
    ? `【本聊天锁定外观】${JSON.stringify(appearance)}。只在本人栏按可见部位使用锁定值，禁止写冲突词或上报该字段变化。公共画面栏只写环境、取景与动作。` : '';
  return [clothes, looks].filter(Boolean).join('\n');
}

export function visualArchiveNote(archive: { pending: string; facts: string; changes: VisualChanges }): string {
  const changes = Object.fromEntries(Object.entries(archive.changes).flatMap(([name, { wear, ...fields }]) => {
    const outfit = fields.outfit;
    const active = activeWardrobeWear(typeof outfit === 'string' ? matchWardrobeWear(outfit,wear) : wear);
    const keyedWear = typeof outfit === 'string' ?
      Object.fromEntries(Object.entries(active).map(([item,state])=>[wardrobeId(item),state])) : active;
    const summary = {
      ...fields,
      ...(outfit ? { outfit:Object.fromEntries(wardrobeParts(outfit).map(item=>[wardrobeId(item),item])) } : {}),
      ...(Object.keys(keyedWear).length ? { wear:keyedWear } : {}),
    };
    return Object.keys(summary).length ? [[name,summary]] : [];
  }));
  return [archive.facts && `【已确认的前情】${archive.facts}`,
    Object.keys(changes).length && `【当前造型】${JSON.stringify(changes)}。outfit 是衣物配置，wear 是当前穿法。沿用未变化的档案，其次用固定档案。`,
    archive.pending && `【尚未记录的较早正文，仅用于续接，无需为其选图】\n${archive.pending}`].filter(Boolean).join('\n');
}

/** Verify the final prose still owns the analyzed prefix before persisting. */
export async function saveVisualArchive(
  floor: number, chatId: string, message: STMessage, swipe: number | null, tags: string[], basis: string,
  points: VisualPoint[], manual?: VisualChanges, outfitLockChanges?: Record<string, LockedOutfit | null>, appearanceLockChanges?: AppearanceLockChanges,
): Promise<boolean> {
  const context = getContext();
  const live = context?.chat[floor];
  if (!context || !live) return false;
  const key = String(swipe ?? 0);
  const text = visualStory(live.mes, tags);
  if (!text || readVisualArchive(context.chat, floor, tags, undefined, { includeLocks: false, includePending: false }).basis !== basis) return false;
  if (points.some(point => point.end > text.length || point.hash !== signature(text.slice(0, point.end)))) return false;
  const existing = branchOf(live);
  const previous = existing?.basis === basis && Array.isArray(existing.points) ? existing.points
    .filter(point => point && point.end <= text.length && point.hash === signature(text.slice(0, point.end))) : [];
  const retained = new Map(previous.map(point => [point.end, point]));
  for (const point of points) {
    const prior = retained.get(point.end);
    retained.set(point.end, prior && point.complete === false
      ? { ...prior, changes: mergeVisualChanges(prior.changes, point.changes) }
      : point);
  }
  const savedManual = existing?.manual &&
    existing.manual.end <= text.length && existing.manual.hash === signature(text.slice(0, existing.manual.end))
    ? existing.manual : undefined;
  const currentManual = manual ? {
    ...savedManual, end: text.length, hash: signature(text), changes: mergeVisualChanges(savedManual?.changes, manual),
  } : savedManual;
  let locksUpdate: VisualChatLocks | undefined;
  if (outfitLockChanges || appearanceLockChanges) {
    const previous = chatLocks(context.chat);
    const appearance = Object.assign(Object.create(null) as AppearanceLockChanges, previous?.appearance);
    for (const [name, fields] of Object.entries(appearanceLockChanges ?? {})) {
      appearance[name] = { ...appearance[name], ...fields };
    }
    locksUpdate = { v: 1, outfits: { ...previous?.outfits, ...outfitLockChanges }, appearance };
  }
  const next: VisualReceipt = { v: 1, branches: { ...(receipt(live.extra)?.branches ?? {}),
    [key]: { basis, points: [...retained.values()].sort((a, b) => a.end - b.end), ...(currentManual ? { manual: currentManual } : {}) } } };
  // A streaming reanalysis can race with a later floor. Only the captured floor and swipe own this update.
  const result = await applyMessageText(floor, raw => visualStory(raw, tags) === text ? raw : null,
    chatId, swipe, message, { key: VISUAL_EXTRA, value: next },
    { chatMetadataUpdate: locksUpdate && { key: VISUAL_LOCKS_META, value: locksUpdate } });
  if (result === 'saved') visualArchiveRevision.value++;
  return result === 'saved';
}
