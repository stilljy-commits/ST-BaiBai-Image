import { describe, expect, it } from 'vitest';
import { buildNaiParameters } from '@/backends/nai';
import type { ImageCharacterPrompt, ImagePlan } from '@/autoTag/protocol';
import { settings } from '@/state/settings';
import { parseImageTagContent, serializeImageTag } from '@/st/imageTagRegex';
import { finalizeComicPlan } from './plan';

const upper = 'This is the upper panel.';
const lower = 'This is the lower panel.';
const person = (name: string, wardrobe?: string, override: Partial<ImageCharacterPrompt> = {}): ImageCharacterPrompt =>
  ({ name, panel: upper, tag: 'girl, full body', nl: '', wardrobe, ...override });

function request(characters: ImageCharacterPrompt[], enabled = true) {
  const plan: ImagePlan = { changes: [], images: [{
    position: 'P1', sourceLine: 1, tag: 'SFW, comic, 2 panels, ' + upper + ' Full body. ' + lower + ' Full body.',
    nl: '', negative: '', size: 'portrait', characters,
  }] };
  finalizeComicPlan(plan, [], undefined, undefined, undefined, false, true, undefined, enabled);
  const saved = parseImageTagContent(serializeImageTag(plan.images[0]));
  const params = buildNaiParameters({ ...settings.nai, model: 'nai-diffusion-5-full', comicMode: true, comicV2: true },
    { prompt: saved.tag, characters: saved.characters, seed: 42 });
  const captions = (key: 'v4_prompt' | 'v4_negative_prompt') => (params[key] as {
    caption: { char_captions: { char_caption: string }[] };
  }).caption.char_captions.map(actor => actor.char_caption);
  return { positives: captions('v4_prompt'), negatives: captions('v4_negative_prompt') };
}

describe('V2 automatic comic outfit exclusions', () => {
  const pairs = [
    { label: 'visible bodysuits without a wardrobe', a: person('A', undefined, { outfit: 'tight red bodysuit' }),
      b: person('B', undefined, { outfit: 'blue skin-tight bodysuit' }), negatives: ['blue bodysuit', 'red bodysuit'] },
    { label: 'equivalent stocking names', a: person('A', 'sheer black thigh-high stockings', { negative: 'black thighhighs' }),
      b: person('B', 'white thighhighs'), negatives: ['white thigh-high stockings', 'black thigh-high stockings'] },
    { label: 'same color and different sleeves', a: person('A', 'white blouse with puff sleeves'),
      b: person('B', 'white straight-sleeve blouse'), negatives: ['white straight-sleeve blouse', 'white puff-sleeve blouse'] },
    { label: 'compatible sleeve and collar', a: person('A', 'white blouse with puff sleeves'),
      b: person('B', 'white stand-collar blouse'), negatives: ['', ''] },
    { label: 'positive garment detail protects it from a broad negative', a: person('A', 'blue denim jacket with silver buttons', { negative: 'blue jacket, black eyes' }),
      b: person('B', 'red denim jacket'), negatives: ['red denim jacket', 'blue denim jacket'] },
    { label: 'coat colors stay separate from lining colors', a: person('A', 'black leather jacket with red lining'),
      b: person('B', 'red leather jacket with black lining'), negatives: ['red leather jacket', 'black leather jacket'] },
    { label: 'known different garments with shared boots', a: person('A', 'red leather jacket, black boots'),
      b: person('B', 'white lace dress, black ankle boots'), negatives: ['white lace dress', 'red leather jacket'] },
    { label: 'possible layers', a: person('A', 'white linen shirt'),
      b: person('B', 'black denim jacket'), negatives: ['', ''] },
    { label: 'equivalent panel names', a: person('A', 'red jacket'),
      b: person('B', 'blue jacket', { panel: 'Upper panel' }), negatives: ['blue jacket', 'red jacket'] },
    { label: 'separate panels', a: person('A', 'red jacket'),
      b: person('B', 'blue jacket', { panel: lower }), negatives: ['', ''] },
    { label: 'missing panel identity', a: person('A', 'red jacket', { panel: undefined }),
      b: person('B', 'blue jacket', { panel: undefined }), negatives: ['', ''] },
    { label: 'different hair colors with existing styles and no eyes', a: person('A', undefined, { tag: 'girl, full body, long wavy blonde hair, brown eyes' }),
      b: person('B', undefined, { tag: 'girl, full body, long straight brown hair, black eyes' }), negatives: ['brown hair', 'blonde hair'] },
    { label: 'own highlights prevent a broad hair exclusion', a: person('A', undefined, { tag: 'girl, full body, brown hair, blonde highlights' }),
      b: person('B', undefined, { tag: 'girl, full body, blonde hair' }), negatives: ['', 'brown hair'] },
    { label: 'do not infer clothing when explicitly hidden', a: person('A', undefined, { tag: 'girl, full body, red jacket', clothingVisible: false }),
      b: person('B', 'blue jacket'), negatives: ['', ''] },
    { label: 'focus excludes shoes out of frame', a: person('A', 'red jacket, black shoes', { outfitView: 'red jacket' }),
      b: person('B', 'blue jacket, white shoes', { outfitView: 'blue jacket' }), negatives: ['blue jacket', 'red jacket'] },
  ];
  it.each(pairs)('keeps the right per-person negatives for $label', ({ a, b, negatives }) => {
    expect(request([a, b]).negatives).toEqual(negatives);
    expect(request([a, b]).positives).toEqual(request([a, b], false).positives);
  });

  it('deduplicates two descriptions of the same contrasting garment', () => {
    const a = person('A', 'red jacket, gray shirt');
    const b = person('B', 'blue jacket, yellow shirt');
    const c = person('C', 'blue denim jacket, green shirt');
    expect(request([a, b, c]).negatives[0]).toBe('blue jacket, green shirt, yellow shirt');
    expect(request([a, c, b]).negatives[0]).toBe('blue jacket, green shirt, yellow shirt');
  });

  it('does not spend all three places on the first neighbor', () => {
    const a = person('A', 'red jacket, white shirt, navy trousers, black boots');
    const b = person('B', 'blue jacket, grey shirt, brown trousers, beige boots');
    const c = person('C', 'yellow jacket, green shirt, black trousers, white boots');
    expect(request([a, b, c]).negatives[0]).toBe('blue jacket, yellow jacket, gray shirt');
    expect(request([a, c, b]).negatives[0]).toBe('blue jacket, yellow jacket, gray shirt');
  });
});
