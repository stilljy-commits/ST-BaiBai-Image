import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { AppearanceLocks, VisualLookField } from '@/autoTag/visualArchive';

const traits: Record<Exclude<VisualLookField, 'extra'>, RegExp> = {
  hair: /\b(?:hair|hairstyle|haircut|bangs|ponytails?|twintails?|pigtails?|braids?|buns?|bob cut|updo|buzz cut|afro|bald|balding|wig)\b/i,
  eyes: /\b(?:heterochromia|irises?|pupils?)\b|\b(?:red|blue|green|black|white|gray|grey|brown|dark|light|gold(?:en)?|amber|hazel|purple|pink|violet|yellow|cyan|teal|silver|aqua|orange|multicolored)\b[^,;]{0,24}\beyes?\b/i,
  skin: /\b(?:pale|fair|light|dark|deep|tan(?:ned)?|olive|brown|black|white|pink|porcelain|dusky|golden|warm|cool|blue|green|purple)\b[^,;]{0,24}\b(?:skin|complexion)\b|\b(?:sunburn(?:t|ed)?|albinism)\b/i,
  body: /\b(?:tall|short stature|short stack|short woman|short man|petite|slender|slim|skinny|lanky|curvy|muscular|athletic build|stocky|plump|fat|chubby|obese|plus size|bodybuilder|thin waist|narrow waist|wide hips|broad shoulders|long legs|short legs|body type|bust|breasts?)\b|^(?:short|thin|lean)$/i,
  makeup: /\b(?:makeup|lipstick|lip gloss|eyeliner|eyeshadow|eye shadow|mascara|rouge|foundation|face powder|false lashes|falsies|lip tint)\b/i,
};

const eyewear = /\b(?:glasses|eyeglasses|sunglasses|goggles|spectacles|monocle|eyepatch)\b/i;
const eyewearDescription = /\b(?:(?:round|square|oval|thick|thin|tinted|dark|black|white|red|blue|gold|silver|plastic|metal|frameless|rimless|wire[- ]rimmed|(?:[a-z]+-)?framed)\s+)*(glasses|eyeglasses|sunglasses|goggles|spectacles|monocle|eyepatch)\b/i;
const adjustsEyewear = /\b(?:adjust(?:s|ed|ing)?|straighten(?:s|ed|ing)?|nudg(?:e|es|ed|ing)|push(?:es|ed|ing)?\s+up|push(?:es|ed|ing)?[^,;]{1,35}\bup|lift(?:s|ed|ing)?[^,;]{0,32}\b(?:nose|frame|bridge))\b/i;
const concealedHair = /\b(?:hair (?:out of frame|(?:is )?(?:fully )?(?:hidden|covered|concealed|not visible))|(?:hood|hat|headscarf|helmet|veil) (?:hiding|covering|concealing) (?:her |his |their |the )?hair)\b/i;

const details = [
  eyewear,
  /\b(?:freckles?|beauty marks?|moles?)\b/i, /\bscars?\b/i, /\btattoos?\b/i,
  /\b(?:facial hair|beard|mustache|moustache|stubble)\b/i,
  /\b(?:hairclips?|hairpins?|hair clips?|hair pins?|headband|scrunchie|ribbon in (?:her|his|their) hair)\b/i,
  /\b(?:earrings?|ear studs?)\b/i, /\b(?:piercings?|nose rings?)\b/i,
];

function visible(field: VisualLookField, frame: string, value: string): boolean {
  const noHead = /\b(?:head out of frame|cropped head|faceless shot|neck down|from the neck down|lower body|(?:hands?|fingers?|fingertips?|feet|shoes?|legs) (?:close[- ]?up|only)|only (?:the )?(?:hands?|fingers?|fingertips?) (?:are )?visible|close[- ]?up (?:on|of) (?:her |his |their |the |an? )?(?:hands?|fingers?|fingertips?|feet|shoes?|legs))\b/i.test(frame);
  const faceDetail = /\b(?:headshot|(?:eyes?|face|head|mouth) (?:close[- ]?up|only)|close[- ]?up (?:on|of) (?:her |his |their |the )?(?:eyes?|face|head|mouth))\b/i.test(frame);
  const rear = /\b(?:from behind|rear view|back view)\b/i.test(frame);
  const isolatedFaceFeature = /\b(?:eyes?|mouth) (?:close[- ]?up|only)|\bclose[- ]?up (?:on|of) (?:her |his |their |the )?(?:eyes?|mouth)\b/i.test(frame);
  if (field === 'eyes') return !noHead && !rear && !/\b(?:eyes closed|closed eyes|eyes shut|blindfolded|wearing a blindfold|eyes out of frame|face hidden)\b/i.test(frame);
  if (field === 'makeup') return !noHead && !rear;
  if (field === 'hair') return !noHead && !isolatedFaceFeature && !concealedHair.test(frame);
  if (field === 'body') return !faceDetail && !noHead;
  if (field === 'extra' && eyewear.test(value)) return !noHead && !rear;
  if (field === 'extra' && details.some(pattern => pattern.test(value)) && !/\b(?:scar|tattoo|piercing)\b/i.test(value)) return !noHead;
  return true;
}

/** Keep actions, other traits and weighted groups when replacing this person's locked traits. */
export function applyComicAppearanceLocks(character: ImageCharacterPrompt, locks: AppearanceLocks, known: Partial<Record<VisualLookField,string>> = {}): ImageCharacterPrompt {
  if (!Object.hasOwn(locks,character.name)) return character;
  const pinned=locks[character.name];
  const fields=Object.keys(pinned) as VisualLookField[];
  const phrases=(value:string) => value.split(/[,;\n]/).map(part=>part.trim()).filter(Boolean);
  const normalized=(value:string) => value.toLowerCase().replace(/[_{}[\]]/g,' ').replace(/\s+/g,' ').trim();
  const matches=(part:string, field:VisualLookField) => {
    const tag=normalized(part);
    if(phrases(known[field]??'').some(value=>normalized(value)===tag))return true;
    if(field==='extra')return details.some(pattern=>pattern.test(pinned.extra??'')&&pattern.test(tag));
    if(field==='hair'&&details[5].test(tag))return false;
    if(field==='body'&&/\b(?:hair|sleeves|coat|skirt|dress|boots|train|horse|chair)\b/i.test(tag))return false;
    return traits[field].test(tag);
  };
  const conflicting=(part:string)=>fields.some(field=>matches(part,field)||
    phrases(pinned[field]??'').some(value=>normalized(value)===normalized(part)));
  const pinnedEyewear=pinned.extra?.match(eyewear)?.[0];
  const keepPhrase=(value:string,positive:boolean)=>{
    const part=value.trim();
    if(!conflicting(part))return part;
    if(positive&&concealedHair.test(part)&&!fields.some(field=>field!=='hair'&&matches(part,field)))return part;
    if(positive&&pinnedEyewear&&adjustsEyewear.test(part)&&eyewear.test(part)){
      return part.replace(eyewearDescription,pinnedEyewear);
    }
    return '';
  };
  const strip=(text:string,positive=false)=> (text.match(/[ \t]*[+-]?(?:\d+(?:\.\d+)?)?::[^:]*::|[^,;\n]+/g)??[]).flatMap(part=>{
    const group=part.trim().match(/^([+-]?(?:\d+(?:\.\d+)?)?::)([^:]*)(::)$/);
    if(!group)return [keepPhrase(part,positive)];
    const remaining=phrases(group[2]).map(value=>keepPhrase(value,positive)).filter(Boolean).join(', ');
    return remaining?[group[1]+remaining+group[3]]:[];
  }).filter(Boolean);
  const [tag,tail='']=character.tag.split(/(?=\n\s*Text:)/i,2);
  const frame=[character.framing,tag].filter(Boolean).join(', ');
  const additions=fields.flatMap(field=>phrases(pinned[field]??'').filter(value=>visible(field,frame,value)));
  const positive=[...strip(tag,true),...new Set(additions)].join(', ')+tail;
  const negative=character.negative ? strip(character.negative).join(', ') : character.negative;
  return {...character,tag:positive,negative};
}
