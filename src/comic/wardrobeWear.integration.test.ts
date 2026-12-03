import { describe, expect, it } from 'vitest';
import { prepareTargetText } from '@/autoTag/clean';
import { parseImagePlan } from '@/autoTag/protocol';
import { archivedOutfits, archivedWear, readVisualArchive, visualArchiveNote, visualPoint, visualPointsForImages, VISUAL_EXTRA } from '@/autoTag/visualArchive';
import { buildNaiParameters } from '@/backends/nai';
import { settings } from '@/state/settings';
import type { STMessage } from '@/st/context';
import { parseImageTagContent, serializeImageTag } from '@/st/imageTagRegex';
import { ComicWardrobeLedger } from './characters';
import { finalizeComicPlan } from './plan';
import { matchWardrobeWear, wardrobeId } from './wardrobe';

const person = '林夏', friend = '陈宁';
const coat = 'red wool coat with brass buttons and a wide collar';
const shirt = 'white matte turtleneck with long sleeves';
const trousers = 'navy straight-leg trousers', shoes = 'black leather boots';
const outfit = [coat,shirt,trousers,shoes].join(', ');
const coatId = wardrobeId(coat);
const prose = '林夏穿着有黄铜扣和宽领的红色羊毛外套进屋。\n\n她解开外套，脱下来搭在椅背上。';
const top = 'This is the upper panel.', bottom = 'This is the lower panel.';
const actor = (panel: string, fields = {}) => ({name:person,panel,tag:'girl, full body',...fields});
const state = (changes: object) => ({complete:true,facts:'Warm light in the waiting room.',changes});
const reply = (text: string, images: object[], visualState?: object) =>
  parseImagePlan(JSON.stringify({changes:[],images,visualState}),prepareTargetText(text,[]).segments,0,3);
const image = (position: string, characters: object[], visualState?: object, base = top+' Full body. '+bottom+' Full body.') =>
  ({position,characters,visualState,tag:'SFW, comic page, '+base,size:'portrait'});
const story = (mes: string): STMessage => ({name:'AI',is_user:false,is_system:false,mes});

function savePoints(chat: STMessage[], floor: number, points: ReturnType<typeof visualPointsForImages>) {
  chat[floor].extra = { [VISUAL_EXTRA]: { v: 1, branches: { 0: { basis: readVisualArchive(chat,floor,[]).basis,points } } } };
}

function naiCaptions(page: Parameters<typeof serializeImageTag>[0]) {
  const saved=serializeImageTag(page);
  expect(saved).not.toMatch(/@wear|"wear":|w[0-9a-z]{5,}":/);
  const {tag,characters}=parseImageTagContent(saved);
  const parameters=buildNaiParameters({...settings.nai,model:'nai-diffusion-5-full',comicMode:true},{prompt:tag,characters,seed:42});
  return (parameters.v4_prompt as {caption:{char_captions:{char_caption:string}[]}}).caption.char_captions.map(row=>row.char_caption);
}

describe('current wardrobe configuration and wear state', () => {
  it('resolves only a unique garment alias and gives the exact garment ID precedence', () => {
    expect(matchWardrobeWear(outfit,{coat:{fit:'unbuttoned'}},true)).toEqual({[coat]:{fit:'unbuttoned'}});
    expect(matchWardrobeWear(outfit+', black rain coat',{coat:{off:true}},true)).toEqual({});
    expect(matchWardrobeWear(outfit,{'blue coat':{off:true}},true)).toEqual({});
    expect(matchWardrobeWear(outfit,{[coatId]:{off:false},coat:{off:true}},true)).toEqual({[coat]:{off:false}});
  });
  it('compares old and new NAI inputs through removing and putting back the same coat', () => {
    const old = reply(prose,[image('P2',[actor(top),actor(bottom,{wardrobePatch:{[coat]:null}})])]);
    finalizeComicPlan(old,[],undefined,undefined,{[person]:outfit},true);
    expect(old.images[0].visualState?.changes[person].outfit).not.toContain(coat);
    const returnProse='天快黑了，她重新穿上搭在椅背上的那件外套。';
    const oldReturn=reply(returnProse,[image('P1',[actor(top)])]);
    finalizeComicPlan(oldReturn,[],undefined,undefined,archivedOutfits(old.images[0].visualState?.changes),true);
    expect(naiCaptions(oldReturn.images[0])[0]).not.toContain(coat);

    const next=reply(prose,[image('P2',[actor(top),actor(bottom,{wear:{[coatId]:{off:true}},outfitView:[coat,shirt,trousers,shoes].join(', ')})],
      state({[person]:{wear:{[coatId]:{off:true}}}}))]);
    finalizeComicPlan(next,[],undefined,undefined,{[person]:outfit},true,true,{},true,{});
    const [before,after]=naiCaptions(next.images[0]);
    expect(before).toContain(coat);
    expect(after).not.toContain(coat);
    expect(after).toContain(shirt);
    const chat=[story('林夏出门。'),story(prose),story('同伴独自在走廊等候。'),story(returnProse)];
    savePoints(chat,0,[visualPoint(chat[0].mes,{[person]:{outfit}},'Doorway')]);
    savePoints(chat,1,visualPointsForImages(prose,[],next.images));
    const archive=readVisualArchive(chat,3,[],undefined,{includePending:false});
    expect(archive.changes[person]).toMatchObject({outfit,wear:{[coat]:{off:true}}});
    expect(visualArchiveNote(archive)).toContain('"'+coatId+'":{"off":true}');
    const rewear=reply(returnProse,[image('P1',[actor(top,{wear:{[coatId]:{off:false}}})])]);
    finalizeComicPlan(rewear,[],undefined,undefined,archivedOutfits(archive.changes),true,true,{},true,archivedWear(archive.changes));
    expect(naiCaptions(rewear.images[0])[0]).toContain(coat);
    savePoints(chat,3,visualPointsForImages(returnProse,[],rewear.images));
    expect(visualArchiveNote(readVisualArchive(chat,4,[],undefined,{includePending:false}))).not.toContain('"wear"');
  });

  it('keeps an end-only change out of an earlier frame with the same image position', () => {
    const end=state({[person]:{outfit:shirt}});
    const old=reply(prose,[image('P2',[actor(top),actor(bottom)],end)]);
    finalizeComicPlan(old,[],undefined,undefined,{[person]:outfit},true);
    expect(naiCaptions(old.images[0])[0]).not.toContain(coat);
    const next=reply(prose,[image('P2',[actor(top),actor(bottom,{wear:{[coatId]:{off:true}}})],
      state({[person]:{wear:{[coatId]:{off:true}}}}))]);
    finalizeComicPlan(next,[],undefined,undefined,{[person]:outfit},true,true,{},true,{});
    expect(naiCaptions(next.images[0]).map(text=>text.includes(coat))).toEqual([true,false]);
  });

  it('carries a no-image update, clears only the named state, and does not copy damage onto a new coat', () => {
    const onlyText='她在空廊里脱下外套，撕裂的左袖口没有修补。';
    const chat=[story('林夏穿着外套。'),story(onlyText)];
    savePoints(chat,0,[visualPoint(chat[0].mes,{[person]:{outfit,wear:{[coat]:{fit:'unbuttoned'}}}},'Hallway')]);
    const analysis=reply(onlyText,[],state({[person]:{wear:{[coatId]:{off:true,condition:'torn at the left cuff'},unknown:{off:true}}}}));
    const previous=readVisualArchive(chat,1,[]);
    finalizeComicPlan(analysis,[],undefined,undefined,archivedOutfits(previous.changes),true,true,{},true,archivedWear(previous.changes));
    expect(analysis.images).toHaveLength(0);
    savePoints(chat,1,visualPointsForImages(onlyText,[],analysis.images,true,analysis.visualState));
    const archive=readVisualArchive(chat,2,[]);
    expect(archive.changes[person].wear).toEqual({[coat]:{off:true,fit:'unbuttoned',condition:'torn at the left cuff'}});
    const blue='blue canvas jacket with a zipper';
    const next=reply(prose,[image('P2',[actor(top,{wear:{[coatId]:{off:false,fit:null}}}),
      actor(bottom,{wardrobePatch:{[coat]:blue}})])]);
    finalizeComicPlan(next,[],undefined,undefined,archivedOutfits(archive.changes),true,true,{},true,archivedWear(archive.changes));
    const [buttoned,replaced]=naiCaptions(next.images[0]);
    expect(buttoned).toContain(coat+' torn at the left cuff');
    expect(buttoned).not.toContain('unbuttoned');
    expect(replaced).toContain(blue);
    expect(replaced).not.toMatch(/torn|red wool/);
    expect(replaced).toContain(trousers);
  });

  it('does not let a cropped panel, another character, or future analysis change what is worn', () => {
    const book=new ComicWardrobeLedger();
    const clothes={[person]:outfit,[friend]:outfit};
    const first=reply(prose,[image('P1',[actor(top,{outfitView:'',wear:{badId:{off:true}}})])]);
    const second=reply(prose,[image('P2',[actor(top,{wear:{[coatId]:{off:true}}}),{...actor(top),name:friend}])]);
    finalizeComicPlan(second,[],book,undefined,clothes,true,true,{},true,{});
    finalizeComicPlan(first,[],book,undefined,clothes,true,true,{},true,{});
    expect(naiCaptions(first.images[0])[0]).not.toContain(coat);
    expect(first.images[0].visualState).toBeUndefined();
    expect(naiCaptions(second.images[0]).map(text=>text.includes(coat))).toEqual([false,true]);
    expect(book.wearBefore(second.images[0].sourceLine,{})).toEqual({});
    expect(book.wearBefore(second.images[0].sourceLine+1,{})[person][coat].off).toBe(true);
  });

  it('keeps the locked configuration but follows how the coat is worn', () => {
    const next=reply(prose,[image('P2',[actor(top,{wear:{[coatId]:{off:false}}})],
      state({[person]:{outfit:'blue jacket',wear:{[coatId]:{off:false}}}}))]);
    finalizeComicPlan(next,[],undefined,undefined,{[person]:outfit},true,true,{[person]:outfit},true,{[person]:{[coat]:{off:true,condition:'torn cuff'}}});
    expect(naiCaptions(next.images[0])[0]).toContain(coat+' torn cuff');
    expect(naiCaptions(next.images[0])[0]).not.toContain('blue jacket');
    expect(next.images[0].visualState?.changes[person]).toMatchObject({wear:{[coat]:{off:false}}});
    expect(next.images[0].visualState?.changes[person].outfit).toBeUndefined();
    const chat=[story(prose)];
    savePoints(chat,0,[visualPoint(prose,{[person]:{outfit,wear:{[coat]:{off:true}}}},'Hallway')]);
    const branch=(chat[0].extra as any)[VISUAL_EXTRA].branches[0];
    branch.manual={...branch.points[0],changes:{},outfitLocks:{[person]:outfit}};
    const archive=readVisualArchive(chat,1,[]);
    expect(archive.changes[person].outfit).toBe(outfit);
    expect(archive.outfitLocks[person]).toBe(outfit);
  });

  it('keeps a damp cuff when a later page drops rolled sleeves and suppresses it in a face crop', () => {
    const close = top + ' Close-up on her face and shoulders.';
    const locked = { [person]: outfit };
    const plan = reply(prose, [image('P2', [
      actor(top, { tag: 'girl, upper body, damp left cuff', outfitView: coat, wear: { [coatId]: { off: false, state: 'left sleeve down with a damp cuff' } } }),
      actor(bottom, { tag: 'girl, close-up on face and shoulders', outfitView: coat + ', shoulders visible' }),
    ], undefined, top + ' Upper body. ' + close.replace(top, bottom))]);
    finalizeComicPlan(plan, [], undefined, new Set(), locked, true, true, locked, true,
      { [person]: { [coat]: { off: true, fit: 'left sleeve rolled to elbow', condition: 'damp cuff' } } });
    const [first, cropped] = naiCaptions(plan.images[0]);
    expect(first).toContain('left sleeve down with a damp cuff');
    expect(first).not.toContain('rolled to elbow');
    expect(cropped).toContain(coat);
    expect(cropped).not.toMatch(/damp cuff|trousers|boots|rolled to elbow/);
    expect(plan.images[0].visualState?.changes[person].wear?.[coat]).toEqual({off:false,state:'left sleeve down with a damp cuff'});
  });

  it('retains the old garment on a malformed real change and applies a valid replacement as one item', () => {
    const replacement = 'yellow waterproof raincoat with a zipper';
    const wrong = reply(prose, [image('P1', [actor(top, { wardrobePatch: `replace coat with ${replacement}`, wear: { [coatId]: { off: true } } })])]);
    finalizeComicPlan(wrong, [], undefined, new Set(), { [person]: outfit }, true, true, {}, true, {});
    expect(naiCaptions(wrong.images[0])[0]).toContain(coat);
    expect(wrong.images[0].visualState?.changes[person]?.wear?.[coat]?.off).toBeUndefined();
    const corrected = reply(prose, [image('P1', [actor(top, { wardrobePatch: { [coat]: replacement } })])]);
    finalizeComicPlan(corrected, [], undefined, new Set(), { [person]: outfit }, true, true, {}, true,
      { [person]: { [coat]: { state: 'damp cuff' } } });
    const caption = naiCaptions(corrected.images[0])[0];
    expect(caption).toContain(replacement);
    expect(caption).toContain(trousers);
    expect(caption).not.toMatch(/brass buttons|wide collar|damp cuff/);
    expect(corrected.images[0].visualState?.changes[person].outfit).toBe([replacement,shirt,trousers,shoes].join(', '));
  });

  it('reads wear from V1 sections and sends only the composed tags', () => {
    const legacy=['<image>','@page','SFW, comic page','@panel P1',top+' Full body.',
      '@character C1 '+person,'girl, full body','@wear',JSON.stringify({[coatId]:{fit:'unbuttoned'}}),'</image>'].join('\n');
    const plan=reply(prose,[{...image('P1',[]),tag:legacy}]);
    finalizeComicPlan(plan,[],undefined,undefined,{[person]:outfit},true,true,{},false,{});
    expect(naiCaptions(plan.images[0])[0]).toContain(coat+' unbuttoned');
  });
});
