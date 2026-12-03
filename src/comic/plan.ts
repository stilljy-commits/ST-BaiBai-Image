import type { ImageInsertion, ImagePlan, ImageCharacterPrompt } from '@/autoTag/protocol';
import { archivedOutfits as outfitsFromChanges, archivedWear, isAppearanceFieldLocked, mergeVisualChanges, withoutLockedVisualChanges, type AppearanceLocks, type OutfitLocks, type VisualState } from '@/autoTag/visualArchive';
import { applyComicAppearanceLocks } from './appearanceLocks';
import type { CharTagEntry } from '@/state/charTags';
import { applyComicOutfitLock, comicFixedFields, comicWardrobeUpdates, comicCostumeUpdates, finalizeComicCharacters, ComicWardrobeLedger } from './characters';
import { comicCosplayPrefix, type ComicCostumes } from './costume';
import { matchWardrobeWear, type ComicOutfits, type ComicWear } from './wardrobe';
import { comicPanelKey, parseComicSections, comicSectionCharacters, writeComicSections } from './sections';

/** Use an exact, already shared panel location to recover its Base camera.
 * No layout invention or semantic rewriting: ambiguous/missing anchors fall back. */
function nativeFraming(image:ImagePlan['images'][number]):ImagePlan['images'][number]['characters'] {
  const locations=[...new Set(image.characters.map(c=>c.panel?.trim()).filter((p):p is string=>!!p))];
  return image.characters.map(character=>{
    const panel=character.panel?.trim();if(!panel)return character;
    const at=image.tag.indexOf(panel);if(at<0||image.tag.indexOf(panel,at+panel.length)>=0)return character;
    const end=Math.min(image.tag.length,...locations.filter(p=>p!==panel).map(p=>image.tag.indexOf(p,at+panel.length)).filter(i=>i>=0));
    const camera=image.tag.slice(at+panel.length,end).match(/\b(?:medium close[- ]?up|close[- ]?up|upper body|bust shot|waist[- ]up|medium shot|full body(?: view)?|wide shot|headshot|portrait)\b/i)?.[0];
    return camera?{...character,framing:camera}:character;
  });
}

function applyInteractions(characters: ImageCharacterPrompt[], interactions: ImageInsertion['interactions']) {
  for (const interaction of interactions ?? []) {
    const panel = comicPanelKey(interaction.panel);
    const inPanel = (name: string) => characters.filter(c => {
      if (c.name !== name) return false;
      if (c.panel?.trim()) return comicPanelKey(c.panel) === panel;
      // Saved captions may carry the location at either end. Match only the
      // full existing location once; never guess a different panel or actor.
      const text = comicPanelKey(c.tag), at = text.indexOf(panel);
      return at >= 0 && text.indexOf(panel, at + panel.length) < 0 &&
        !/[\p{L}\p{N}]/u.test(text[at - 1] ?? '') &&
        !/[\p{L}\p{N}]/u.test(text[at + panel.length] ?? '');
    });
    const source = inPanel(interaction.source), target = inPanel(interaction.target);
    if (source.length !== 1 || target.length !== 1) continue;
    for (const [character, pose, role] of [
      [source[0], interaction.sourcePose, 'source'],
      [target[0], interaction.targetPose, 'target'],
    ] as const) {
      const [visual, dialogue] = character.tag.split(/(?=\n\s*Text:)/i, 2);
      const { action } = interaction;
      const parts: string[] = [], seen = new Set<string>();
      const append = (tag: string) => {
        const value = tag.trim(), key = value.toLowerCase();
        if (value && !seen.has(key)) { parts.push(value); seen.add(key); }
      };
      const paired = action ? `${interaction.mutual ? 'mutual' : role}#${action}` : '';
      for (const tag of visual.split(',').map(tag => tag.trim())) {
        const pairedAction = tag.match(/^(?:source|target|mutual)#(.+)$/i)?.[1].toLowerCase();
        if (action && pairedAction === action) append(paired);
        else if (tag) { parts.push(tag); seen.add(tag.toLowerCase()); }
      }
      if (paired) append(paired);
      for (const tag of pose.split(',')) append(tag);
      character.tag = parts.join(', ') + (dialogue ?? '');
    }
  }
}

export function checkedVisualState(state: VisualState, outfits: ComicOutfits, entries: readonly CharTagEntry[], locks: OutfitLocks, appearanceLocks: AppearanceLocks): VisualState {
  const changes = withoutLockedVisualChanges(state.changes, locks, appearanceLocks);
  let complete = state.complete !== false;
  const checked = Object.fromEntries(Object.entries(changes).flatMap(([name, { wear, ...fields }]) => {
    const entry = entries.find(item => item.name === name);
    const fallback = entry && comicFixedFields(entry).outfit;
    const configured = Object.hasOwn(locks,name) ? locks[name] : fields.outfit === undefined ? outfits[name] : fields.outfit;
    const valid = matchWardrobeWear(configured ?? fallback ?? '', wear,true);
    if(Object.keys(valid).length!==Object.keys(wear??{}).length)complete=false;
    return Object.keys(valid).length ? [[name, { ...fields, wear: valid }]] :
      Object.keys(fields).length ? [[name, fields]] : [];
  }));
  return complete ? { ...state, changes: checked } : { facts:'', changes:checked, complete:false };
}

/** Applies the same local completion to standard/simple/fast results. Only
 * accepted wardrobe states are shared, keyed by original source order. */
export function finalizeComicPlan(plan:ImagePlan,entries:readonly CharTagEntry[],ledger?:ComicWardrobeLedger,locked:ReadonlySet<string>=new Set(),archivedOutfits:ComicOutfits={},recordVisual=false,allowObservedSeed=true,outfitLocks:OutfitLocks={},automaticV2Exclusions=false,wear?:ComicWear,appearanceLocks:AppearanceLocks={}):void {
  let outfits={...archivedOutfits};
  let costumes:ComicCostumes={};
  const history=ledger??new ComicWardrobeLedger();
  let previousLine=-Infinity;
  let currentEntries=entries;
  for(const image of [...plan.images].sort((a,b)=>a.sourceLine-b.sourceLine)){
    outfits={...outfits,...history.before(image.sourceLine),...outfitLocks};
    costumes={...costumes,...history.costumesBefore(image.sourceLine)};
    const current=entries.map(e=>({...e,fields:{...e.fields}}));
    for(const change of plan.changes){
      if(change.field==='new'&&!current.some(e=>e.name===change.name)){
        try{current.push({name:change.name,fields:JSON.parse(change.value),raw:'',nl:change.nl??'',source:'ai',desc:'',history:[]});}catch{/* Existing plan validation owns malformed introductions. */}
      }
    }
    for(const change of [...plan.changes].sort((a,b)=>a.sourceLine-b.sourceLine)){
      if(change.field==='new'||change.sourceLine>image.sourceLine||locked.has(change.name)||
        isAppearanceFieldLocked(appearanceLocks,change.name,change.field)||
        change.field==='outfit'&&Object.hasOwn(outfitLocks,change.name))continue;
      const entry=current.find(e=>e.name===change.name);
      if(entry&&Object.hasOwn(entry.fields,change.field)){
        entry.fields[change.field as keyof typeof entry.fields]=change.value;
        if(change.field==='outfit'&&change.sourceLine>previousLine){
          outfits[change.name]=change.value;
          costumes[change.name]=null;
          history.accept(change.sourceLine,{[change.name]:change.value},{[change.name]:null});
        }
      }
    }
    currentEntries=current;
    const sections=parseComicSections(image.tag);
    const drafts=sections?comicSectionCharacters(sections):nativeFraming(image);
    applyInteractions(drafts, image.interactions);
    const draft=drafts.map(character=>applyComicAppearanceLocks(applyComicOutfitLock(character,outfitLocks),
      appearanceLocks,current.find(entry=>entry.name===character.name)?.fields));
    if(image.visualState)image.visualState={...image.visualState,changes:withoutLockedVisualChanges(image.visualState.changes,outfitLocks,appearanceLocks)};
    const protectKnownOutfit=recordVisual||Object.keys(archivedOutfits).length>0||
      draft.some(character=>character.outfitView!==undefined||character.wardrobePatch!==undefined);
    const endOutfits=outfitsFromChanges(image.visualState?.changes);
    if(!wear&&!image.earlyFrame){
      for(const [name,outfit] of Object.entries(endOutfits)){
        // A panel change already supplies its own effective moment. Do not
        // apply the final outfit to panels before that change.
        if(draft.some(character=>character.name===name&&(character.wardrobe!==undefined||character.wardrobePatch)))continue;
        outfits[name]=outfit;
        delete costumes[name];
      }
    }
    for(const character of draft){
      if(!character.wardrobePatch||outfits[character.name]!=null)continue;
      const entry=current.find(item=>item.name===character.name);
      const fixed=entry&&comicFixedFields(entry).outfit;
      if(fixed)outfits[character.name]=fixed;
    }
    const updates=comicWardrobeUpdates(draft,outfits,costumes,false,protectKnownOutfit,allowObservedSeed);
    const costumeUpdates=comicCostumeUpdates(draft,outfits,costumes,protectKnownOutfit);
    const observed=recordVisual&&(!image.earlyFrame||wear)
      ?comicWardrobeUpdates(draft,outfits,costumes,true,protectKnownOutfit,allowObservedSeed):{};
    const wearUpdates: ComicWear | undefined=wear ? Object.create(null):undefined;
    const characters=finalizeComicCharacters(draft,{entries:current,outfits,costumes,protectKnownOutfit,allowObservedSeed,outfitLocks,automaticV2Exclusions:automaticV2Exclusions&&!sections,
      wear:wear && history.wearBefore(image.sourceLine,wear),wearUpdates});
    const endState=image.visualState && (wear ? checkedVisualState(image.visualState,outfits,current,outfitLocks,appearanceLocks) : image.visualState);
    if (recordVisual && (!image.earlyFrame||wear)) {
      const state = endState ?? { facts: '', changes: {}, complete: false as const };
      const clothes = Object.fromEntries(Object.entries(observed).map(([name, outfit]) => [name, { outfit }]));
      const worn = Object.fromEntries(Object.entries(wearUpdates ?? {}).map(([name, change]) => [name, { wear: change }]));
      if (endState || Object.keys(clothes).length || Object.keys(worn).length) {
        image.visualState = { ...state, changes: mergeVisualChanges(clothes,worn,state.changes) };
      }
    }else if(endState)image.visualState=endState;
    if(sections){image.tag=writeComicSections(sections,characters);image.characters=[];}
    else image.characters=characters;
    history.accept(image.sourceLine,updates,costumeUpdates,wearUpdates);
    // Keep an end-of-segment change available to later pages, including when
    // this page depicted an earlier point or the character was off screen.
    const endCostumes:ComicCostumes={};
    const stateLine=image.stateSourceLine??image.sourceLine;
    for(const [name,outfit] of Object.entries(endOutfits)){
      if(stateLine===image.sourceLine){
        outfits[name]=outfit;
        delete costumes[name];
      }
      endCostumes[name]=comicCosplayPrefix(outfit??'')??null;
    }
    const endWear=wear && archivedWear(endState?.changes);
    if(Object.keys(endOutfits).length||endWear&&Object.keys(endWear).length){
      history.accept(stateLine,endOutfits,endCostumes,endWear);
    }
    previousLine=image.sourceLine;
  }
  if(wear && plan.visualState){
    const introductions = plan.changes.filter(change => change.field === 'new' && !currentEntries.some(entry => entry.name === change.name));
    const finalEntries = [...currentEntries];
    for(const change of introductions){
      try{finalEntries.push({name:change.name,fields:JSON.parse(change.value),raw:'',nl:change.nl??'',source:'ai',desc:'',history:[]});}catch{/* Validated earlier. */}
    }
    plan.visualState=checkedVisualState(plan.visualState,{...outfits,...history.before(Infinity)},finalEntries,outfitLocks,appearanceLocks);
  }
}
