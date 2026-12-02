const colorWords=/\b(?:red|blue|green|yellow|white|black|brown|purple|pink|orange|grey|gray|silver|golden|gold|navy|beige)\b/g;
const key=(v:string)=>v.toLowerCase().replace(/\s+/g,' ').trim();
const parts=(value:string)=>value.split(/\nText:/i)[0].split(/[,;\n]/).map(key).filter(Boolean);
const hue=(v:string)=>v==='gray'?'grey':v==='golden'?'gold':v;
const outer=/^(?:coat|jacket|blazer)$/;
const upper=/^(?:shirt|blouse|sweater)$/;
const mainGarment=/^(?:coat|jacket|blazer|shirt|blouse|sweater|dress|skirt)$/;
function distinctCut(first:string,second:string):boolean {
  if(first===second||first==='skirt'||second==='skirt')return false;
  return first==='dress'||second==='dress'||outer.test(first)&&outer.test(second)||upper.test(first)&&upper.test(second);
}
function garment(value:string){
  // Only standalone visual tags: no sentences, weights, negations or compound outfits.
  if(/[.:#!()[\]{}]/.test(value)||/\b(?:and|without|no|not|holding|standing|sitting|pulling|putting|taking|removing|gripping|wearing|looking|wears|with|in|over|her|his|their)\b/.test(value))return;
  const match=value.match(/\b(coat|jacket|blazer|shirt|blouse|sweater|dress|skirt|pants|trousers|jeans|boots|shoes|gloves|hat|cap|cardigan|hoodie|vest|uniform|shorts|robe|kimono|yukata|suit|apron|scarf|socks|stockings|tights|leggings|swimsuit|leotard|bodysuit|armor|armour|cape|heels|flats|corset|necktie|bowtie|bow tie|brooch|hair ribbon|hair bow)$/);
  if(!match)return;
  const kind=match[1],colors=[...value.matchAll(colorWords)].map(m=>hue(m[0]));
  return {kind,colors,shape:key(value.replace(colorWords,' '))};
}
function distinctMaterials(first:string,second:string):boolean {
  const material=/\b(?:denim|leather|wool|linen|cotton|velvet|suede)\b/g;
  const partial=/\b(?:trim|collar|cuffs?|sleeves?|panels?|lining|patches)\b/;
  if(partial.test(first)||partial.test(second))return false;
  const a=first.match(material),b=second.match(material);
  return a?.length===1&&b?.length===1&&a[0]!==b[0];
}
export const standaloneGarment = (value:string):boolean => !!garment(key(value));

/** Infer style conflicts only from reliable wardrobes, and suggest only clothes visible on the other actor. */
export function conflictingClothing(own:string,other:string,wardrobes?:{own:string;other:string}):string[]{
  const positive=parts(wardrobes?.own??own);
  const mine=positive.map(garment).filter(v=>!!v);
  const neighborWardrobe=new Set(parts(wardrobes?.other??''));
  return parts(other).filter(candidate=>{
    const next=garment(candidate);if(!next)return false;
    if(neighborWardrobe.has(candidate)&&mainGarment.test(next.kind)&&next.colors.length&&next.shape!==next.kind){
      const sameKind=mine.filter(current=>current.kind===next.kind);
      if(sameKind.length===1&&distinctMaterials(sameKind[0].shape,next.shape))return true;
      const mentioned=new RegExp('\\b'+next.kind+'\\b');
      if(!positive.some(value=>mentioned.test(value))&&mine.some(current=>mainGarment.test(current.kind)&&distinctCut(current.kind,next.kind)))return true;
    }
    return mine.some(current=>current.shape===next.shape&&current.colors.length>0&&next.colors.length>0&&
      !current.colors.some(c=>next.colors.includes(c))||
      /^(?:necktie|bowtie|bow tie)$/.test(current.kind)&&/^(?:necktie|bowtie|bow tie)$/.test(next.kind)&&
      (current.kind==='necktie')!==(next.kind==='necktie'));
  });
}
export function conflictsWithOwnClothing(negative:string,positive:string):boolean{
  const candidate=garment(key(negative));if(!candidate)return false;
  return parts(positive).some(value=>{
    const own=garment(value);
    return own?.kind===candidate.kind&&!distinctMaterials(own.shape,candidate.shape)&&
      (!candidate.colors.length||candidate.colors.every(c=>own.colors.includes(c)));
  });
}
function appearance(value:string) {
  if (!/^(?:(?:very|short|medium|long|shoulder-length|pale|light|dark|red|blue|green|white|black|brown|purple|pink|orange|grey|gray|silver|golden|gold|blond|blonde|auburn) )*(?:hair|eyes)$/.test(value)) return;
  const colors = [...value.matchAll(/\b(?:red|blue|green|white|black|brown|purple|pink|orange|grey|gray|silver|golden|gold|blond|blonde|auburn)\b/g)]
    .map(match => match[0].startsWith('blond') ? 'blond' : hue(match[0]));
  if (colors.length !== 1) return;
  const field=value.endsWith('hair')?'hair':'eyes';
  return {field,color:colors[0],length:field==='hair'?value.match(/\b(?:short|shoulder-length|long)\b/)?.[0]:undefined};
}
export function conflictingAppearance(own:string,other:string):string[] {
  const mine=parts(own).map(appearance).filter(value=>value!==undefined);
  return parts(other).filter(candidate=>{
    const next=appearance(candidate);
    if(!next)return false;
    const sameField=mine.filter(current=>current.field===next.field);
    if(sameField.length!==1)return false;
    const [current]=sameField;
    return current.color!==next.color||!!(current.length&&next.length&&current.length!==next.length);
  });
}
export const isBareColor=(value:string)=>{const v=key(value);return [...v.matchAll(colorWords)].some(m=>m[0]===v);};
