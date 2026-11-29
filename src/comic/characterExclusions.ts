import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import { comicPanelKey } from './sections';
import { wardrobeParts } from './wardrobe';

const colorWords = /\b(?:black|white|red|blue|green|yellow|brown|purple|pink|orange|gray|grey|silver|gold|golden|navy|beige|blond|blonde|auburn)\b/g;
const colors = (value: string) => [...new Set([...value.matchAll(colorWords)].map(([word]) =>
  word === 'grey' ? 'gray' : word === 'golden' ? 'gold' : word === 'blond' ? 'blonde' : word
))];
const noun = /\b(thigh-high stockings|hair bow|hair ribbon|ankle boots|bow tie|high heels|bodysuit|leotard|jacket|coat|blazer|shirt|blouse|sweater|cardigan|hoodie|dress|skirt|trousers|pants|shorts|leggings|stockings|tights|pantyhose|socks|boots|shoes|necktie|bowtie|brooch|scarf|vest|hat|cap|gloves|uniform|hair)$/;
const aliases: Record<string, string> = {
  pants: 'trousers', pantyhose: 'tights', 'ankle boots': 'boots', 'bow tie': 'bowtie',
};
const neckwear = /^(?:necktie|bowtie)$/;
const lowerGarments = /^(?:trousers|shorts|leggings|skirt)$/;
const accessories = /^(?:boots|shoes|high heels|socks|brooch|scarf|hat|cap|gloves|hair bow|hair ribbon)$/;
const prominent = /^(?:bodysuit|leotard|jacket|coat|blazer|dress|thigh-high stockings|stockings|tights)$/;
const styleFeatures = [
  { slot: 'sleeve', word: 'puff-sleeve', pattern: /\bpuff(?:ed)?[ -]sleeves?\b/ },
  { slot: 'sleeve', word: 'straight-sleeve', pattern: /\bstraight[ -]sleeves?\b/ },
  { slot: 'collar', word: 'stand-collar', pattern: /\bstand[ -]collar\b/ },
  { slot: 'collar', word: 'open-collar', pattern: /\bopen[ -]collar\b/ },
] as const;
const materials = /\b(?:denim|leather|wool|linen|cotton|velvet|suede|lace)\b/g;

interface Feature {
  slot: string;
  word: string;
}
interface Item {
  type: string;
  color: string;
  originalNoun: string;
  features: Feature[];
}
export interface ComicExclusionSubject {
  panel?: string;
  visibleClothing: boolean;
  wardrobe?: string;
}

function readItems(text: string): Item[] {
  return wardrobeParts(text.split(/\nText:/i)[0]).flatMap(raw => {
    const item = raw.toLowerCase().replace(/\bthigh[ -]?highs\b/g, 'thigh-high stockings')
      .replace(/^(?:wearing|clad in|dressed in) (?:(?:a|an|the) )?/, '');
    // Reject descriptions that join multiple items, weights and action prose.
    if (/[.:#!()[\]{}]/.test(item) || /\b(?:and|no|not|without|holding|pulling|laying|carrying|wears|taking off|under|over)\b/.test(item)) return [];
    const [head, detail] = item.split(/\s+(?:with|featuring)\s+/, 2);
    const originalNoun = head.match(noun)?.[0];
    const shades = colors(head);
    if (!originalNoun || shades.length !== 1 || detail && noun.test(detail)) return [];
    const type = aliases[originalNoun] ?? originalNoun;
    const features: Feature[] = [];
    const fabric = [...new Set(head.match(materials) ?? [])];
    if (type !== 'hair' && fabric.length === 1) features.push({ slot: 'material', word: fabric[0] });
    for (const { slot, word, pattern } of styleFeatures) if (pattern.test(item)) features.push({ slot, word });
    return [{ type, color: shades[0], originalNoun, features }];
  });
}

function panelLocation(text = ''): string {
  const key = comicPanelKey(text).replace(/-/g, ' ').replace(/\s+/g, ' ');
  const location = key.replace(/^(?:this is )?(?:the )?/, '');
  return /^(?:(?:large|small|upper|lower|left|right|top|bottom|main|single|middle|center|wide|narrow) )+panel$/.test(location) ? location : key;
}

function differingFeature(own: Item, other: Item): Feature | undefined {
  return other.features.find(feature => {
    // A lace overlay can sit over a second material, just as an open collar
    // can coexist with a distinct sleeve. Compare equally placed details.
    if (feature.slot === 'material' && feature.word === 'lace') return false;
    const theirs = other.features.filter(item => item.slot === feature.slot);
    const ours = own.features.filter(item => item.slot === feature.slot);
    return theirs.length === 1 && ours.length === 1 && ours[0].word !== feature.word &&
      !(feature.slot === 'material' && ours[0].word === 'lace');
  });
}

function isOwnItem(own: Item, other: Item): boolean {
  return own.type === other.type && own.color === other.color && !differingFeature(own, other);
}

function contrast(item: Item, visible: Item[], knownOutfits: boolean): { feature?: Feature; score: number } | undefined {
  const matches = visible.filter(own => own.type === item.type);
  if (matches.length === 1) {
    const [own] = matches;
    if (own.color !== item.color) {
      if (item.type === 'hair') return { score: 20 };
      if (prominent.test(item.type)) return { score: 100 };
      if (accessories.test(item.type)) return { score: 55 };
      return { score: lowerGarments.test(item.type) ? 75 : 85 };
    }
    const feature = differingFeature(own, item);
    if (feature) return { feature, score: prominent.test(item.type) ? 80 : 70 };
  }
  if (!matches.length && neckwear.test(item.type) && visible.some(own => neckwear.test(own.type))) return { score: 55 };
  // An identified full dress vs the other person's distinct outerwear was
  // supported already. Require both known wardrobes for this cross-type case.
  const outer = /^(?:jacket|coat|blazer)$/;
  if (!matches.length && knownOutfits &&
      visible.some(own => own.type === 'dress' && outer.test(item.type) || outer.test(own.type) && item.type === 'dress')) {
    return { score: 60 };
  }
}

export function applyComicCharacterExclusions(
  characters: ImageCharacterPrompt[], subjects: ComicExclusionSubject[],
): ImageCharacterPrompt[] {
  const profiles = characters.map((character, index) => {
    const subject = subjects[index];
    const caption = subject.panel && character.tag.startsWith(subject.panel)
      ? character.tag.slice(subject.panel.length) : character.tag;
    const visible = readItems(caption).filter(item => subject.visibleClothing || item.type === 'hair');
    const hairAccents = wardrobeParts(caption.split(/\nText:/i)[0].toLowerCase())
      .filter(part => /\b(?:highlights|streaks|two-tone hair)\b/.test(part)).flatMap(colors);
    return { character, panel: panelLocation(subject.panel), visible, wardrobe: readItems(subject.wardrobe ?? ''), hairAccents };
  });

  return profiles.map((profile, index) => {
    const { character, panel, visible, wardrobe, hairAccents } = profile;
    const neighbors = panel ? profiles.filter(other => other.panel === panel && other.character.name !== character.name) : [];
    const own = [...visible, ...wardrobe];
    const candidates = new Map<string, { term: string; score: number }>();
    const supplied = readItems(character.negative ?? '');
    for (const neighbor of neighbors) {
      for (const item of neighbor.visible) {
        if (own.some(current => isOwnItem(current, item)) || item.type === 'hair' && hairAccents.includes(item.color)) continue;
        const difference = contrast(item, visible, !!subjects[index].wardrobe && neighbor.wardrobe.length > 0);
        if (!difference) continue;
        const feature = difference.feature ?? item.features.find(part => part.slot === 'material');
        const term = [item.color, feature?.word, item.originalNoun].filter(Boolean).join(' ');
        const score = difference.score + (supplied.some(note => isOwnItem(note, item)) ? 1 : 0);
        const key = [item.type, item.color, difference.feature?.word].join('|');
        const existing = candidates.get(key);
        if (!existing || score > existing.score || score === existing.score &&
            (term.length < existing.term.length || term.length === existing.term.length && term < existing.term)) {
          candidates.set(key, { term, score });
        }
      }
    }
    const cap = new Set(neighbors.map(other => other.character.name)).size > 1 ? 3 : 2;
    const negative = [...candidates.values()].sort((a, b) => b.score - a.score || a.term.localeCompare(b.term))
      .slice(0, cap).map(({ term }) => term).join(', ');
    const { negative: _, ...positive } = character;
    return negative ? { ...positive, negative } : positive;
  });
}
