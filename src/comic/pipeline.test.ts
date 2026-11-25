import {describe,it,expect} from 'vitest';
import {buildNaiParameters} from '@/backends/nai';
import {settings,type NaiSettings} from '@/state/settings';
import {parseImagePlan} from '@/autoTag/protocol';
import {applyPositionedCharRefs} from '@/autoTag/charAnchors';
import {prepareStreamBatch} from '@/autoTag/streamBatch';
import {finalizeComicPlan} from './plan';
import {parseImageTagContent,serializeImageTag} from '@/st/imageTagRegex';
import type {CharTagEntry} from '@/state/charTags';
import {ComicWardrobeLedger} from './characters';
const names=['甲','乙'];
const entries:CharTagEntry[]=names.map((name,i)=>({name,fields:{sex:'girl',fandom:'',hair:i?'brown hair':'silver hair',eyes:'green eyes',skin:'',body:'',extra:'',outfit:i?'blue coat':'red coat'},raw:'',nl:'',history:[],source:'manual',desc:''}));
const batch=prepareStreamBatch([{id:'a',input:{text:'成年旅人甲和乙在车站交接地图。',prefix:'',raw:'',intent:'递地图',sourceLine:10}}],[],true);
const fields={position:'M1',nl:'',negative:'',size:'portrait'};
const fullWardrobe = 'white matte turtleneck, split black shoulder straps, black straps attach to the sides of the underbust corset, high-waisted black ultra-thin tight stretch yoga pants, high heels';

it.each([true,false])('keeps selective wardrobe and a shoe change through the NAI request (V2=%s)', comicV2=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2};
  const a='This is the upper panel.', b='This is the middle panel.', c='This is the lower panel.';
  const characters=[
    {name:'甲',panel:a,tag:'girl, collar close-up',outfitView:'white matte turtleneck, split black shoulder straps'},
    {name:'甲',panel:b,tag:'girl, full body',outfit:'white tight top'},
    {name:'甲',panel:c,tag:'girl, full body',wardrobePatch:{'high heels':'black flats'}},
  ];
  const source = ['<image>','@page','SFW, 1girl, comic, 3 panels',...characters.flatMap((ch,i)=>[
    '@panel P'+(i+1), ch.panel+' '+(i?'Full body.':'Close-up.'),'@character C1 甲',ch.tag,
    ...('outfitView' in ch?['@outfit_view',ch.outfitView!]:[]),
    ...('outfit' in ch?['@outfit',ch.outfit!]:[]),
    ...('wardrobePatch' in ch?['@wardrobe_patch',JSON.stringify(ch.wardrobePatch)]:[]),
  ]),'</image>'].join('\n');
  const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,characters:comicV2?characters:[],
    tag:comicV2?`SFW, 1girl, comic, 3 panels, ${a} Close-up. ${b} Full body. ${c} Full body.`:source}]}),batch.target.segments,1,1,batch.markerTargets);
  plan.images[0].tag=applyPositionedCharRefs(plan.images[0].tag,entries,[],10,'tag',new Set()).text;
  finalizeComicPlan(plan,entries,new ComicWardrobeLedger(),undefined,{甲:fullWardrobe},true);
  expect(plan.images[0].visualState?.changes.甲?.outfit).toBe(fullWardrobe.replace('high heels','black flats'));
  const saved=serializeImageTag(plan.images[0]);
  expect(saved).not.toMatch(/outfitView|wardrobePatch|@outfit_view|@wardrobe_patch/);
  const image=parseImageTagContent(saved);
  const params=buildNaiParameters(nai,{prompt:image.tag,characters:image.characters,seed:42});
  const [crop,before,after]=(params.v4_prompt as any).caption.char_captions.map((entry:any)=>entry.char_caption);
  expect(crop).toContain('white matte turtleneck, split black shoulder straps');
  expect(crop).not.toMatch(/corset|yoga pants|high heels/);
  expect(before).toContain(fullWardrobe);
  expect(before).not.toContain('white tight top');
  expect(after).toContain(fullWardrobe.replace('high heels','black flats'));
  expect(after).not.toContain('high heels');
});

it('keeps a segment-end wardrobe out of an earlier frame and renders a later explicit reset',()=>{
  const ledger=new ComicWardrobeLedger();
  const page=(sourceLine:number)=>({position:'P1',sourceLine,tag:'SFW, 1girl, comic',nl:'',negative:'',size:'portrait' as const,
    characters:[{name:'甲',tag:'girl, full body',nl:''}]});
  const endState={facts:'她到了门边。',changes:{甲:{outfit:'black flats, blue trousers'}}};
  const early={...page(3),earlyFrame:true as const,stateSourceLine:5,visualState:endState};
  const inBetween=page(4);
  const later=page(6);
  finalizeComicPlan({images:[early,inBetween,later],changes:[]},entries,ledger,undefined,{甲:fullWardrobe},true);
  expect(early.characters[0].tag).toContain('high heels');
  expect(inBetween.characters[0].tag).toContain('high heels');
  expect(ledger.before(5).甲).toBeUndefined();
  expect(later.characters[0].tag).toContain('black flats, blue trousers');
  const reset={...page(7),visualState:{facts:'换回固定穿搭',changes:{甲:{outfit:null}}}};
  finalizeComicPlan({images:[reset],changes:[]},entries,ledger,undefined,{甲:fullWardrobe},true);
  expect(reset.characters[0].tag).toContain('red coat');
  expect(reset.characters[0].tag).not.toMatch(/black flats|high heels/);
  expect(ledger.before(8).甲).toBeNull();
});
it.each([true,false])('ships only the other actor’s distinctive clothes and hair to each NAI Full negative (V2=%s)',comicV2=>{
  const settingsForNai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2};
  const panel='This is the main panel.';
  const coats=['red leather jacket','white lace dress'];
  const hairs=['short silver hair','long black hair'];
  const characters=names.map((name,index)=>({name,panel,tag:'girl, full body, '+hairs[index],wardrobe:coats[index]+', black ankle boots'}));
  const base='SFW, 2girls, comic';
  const legacy=['<image>','@page',base,'@panel P1',panel+' Full body.',...characters.flatMap((c,i)=>[
    '@character C'+(i+1)+' '+c.name,c.tag,'@wardrobe',c.wardrobe,
  ]),'</image>'].join('\n');
  const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:comicV2?base+'. '+panel+' Full body.':legacy,
    characters:comicV2?characters:[],
  }]}),batch.target.segments,1,1,batch.markerTargets);
  finalizeComicPlan(plan,[]);
  const image=parseImageTagContent(serializeImageTag(plan.images[0]));
  const params=buildNaiParameters(settingsForNai,{prompt:image.tag,characters:image.characters,seed:42});
  const positive=(params.v4_prompt as any).caption.char_captions;
  const negative=(params.v4_negative_prompt as any).caption.char_captions;
  expect(positive.map((card:any)=>card.char_caption.includes('black ankle boots'))).toEqual([true,true]);
  expect(negative.map((card:any)=>card.char_caption)).toEqual(['white lace dress, long black hair','red leather jacket, short silver hair']);
});

it('holds the pinned outfit over legacy, structured and summary changes, with normal framing',()=>{
  const pinned='red velvet jacket, gray trousers, black shoes', panel='This is the upper panel.', cut='This is the lower panel.';
  const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:panel+' Full body. '+cut+' Upper body.',
    characters:[
      {name:'甲',panel,tag:'girl, full body, lavender skirt, green shoes, holding a blue coat',wardrobe:'white lace dress',outfit:'lavender skirt',cosplay:{character:'Other Hero',work:'Another Game'},negative:'red velvet jacket, yellow scarf'},
      {name:'甲',panel:cut,tag:'girl, upper body, blue sweater',wardrobePatch:{'red velvet jacket':'blue sweater'},outfitView:'blue sweater'},
      {name:'乙',panel,tag:'girl, full body',wardrobe:'green wool coat'},
    ],
    visualState:{complete:true,facts:'两人进屋。',changes:{甲:{outfit:'blue sweater',hair:'side braid'},乙:{outfit:'green wool coat'}}},
  }]}),batch.target.segments,1,1,batch.markerTargets);
  finalizeComicPlan(plan,entries,undefined,undefined,{},true,true,{甲:pinned});
  const [full,crop,other]=plan.images[0].characters;
  expect(full.tag).toContain(pinned);
  expect(full.tag).toContain('holding a blue coat');
  expect(full.tag).not.toMatch(/lavender skirt|green shoes|Other Hero|white lace dress/);
  expect(full.negative).not.toContain('red velvet jacket');
  expect(crop.tag).toContain('red velvet jacket');
  expect(crop.tag).not.toMatch(/blue sweater|gray trousers|black shoes/);
  expect(other.tag).toContain('green wool coat');
  expect(plan.images[0].visualState?.changes).toEqual({甲:{hair:'side braid'},乙:{outfit:'green wool coat'}});
});

const v1='<image>\n@page\nSFW, 2girls, comic, 2 panels\n@panel P1\nThis is the upper right panel. Medium shot.\n@character C1 甲\ngirl, holding a map\n@outfit\nred coat\n@negative\nblue coat\n@panel P2\nThis is the lower main panel. Medium shot.\n@character C2 乙\ngirl, receiving a map\n@outfit\nblue coat\n@negative\nred coat\n</image>';
describe('same per-person rendering pipeline in every comic analysis mode',()=>{
 it('anchors horseback embrace to both riders in the same panel only',()=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2:true};
  const panel='This is the large main panel.';
  const cutIn='This is the small upper right panel.';
  const raw={...fields,tag:`SFW, 1girl, 1boy, comic, 2 panels, ${panel} Medium shot, riders sharing one horse. ${cutIn} Close-up on her face.`,
   characters:[{name:'甲',panel,tag:'boy, pulling a cloak'},{name:'乙',panel,tag:'girl, covering her face'},
    {name:'乙',panel:cutIn,tag:'girl, close-up on her face'}],
   interactions:[{panel,source:'甲',target:'乙',action:'hug',sourcePose:'sitting behind her on the same horse, arms around her waist',
    targetPose:'sitting in front of him on the same horse, held around the waist from behind'},
    {panel:cutIn,source:'甲',target:'乙',action:'hug',sourcePose:'leaning forward',targetPose:'looking ahead'}],
  };
  const plan=parseImagePlan(JSON.stringify({changes:[],images:[raw]}),batch.target.segments,1,1,batch.markerTargets);
  finalizeComicPlan(plan,entries);
  const saved=serializeImageTag(plan.images[0]);
  expect(saved).not.toContain('sourcePose');
  const image=parseImageTagContent(saved);
  const caption=(buildNaiParameters(nai,{prompt:image.tag,characters:image.characters,seed:42}).v4_prompt as any).caption;
  const [rear,front,detail]=caption.char_captions.map((item:any)=>item.char_caption);
  expect(rear).toContain('source#hug, sitting behind her on the same horse, arms around her waist');
  expect(front).toContain('target#hug, sitting in front of him on the same horse, held around the waist from behind');
  expect(detail).not.toMatch(/#hug|looking ahead|same horse/);
 });

 it.each([true,false])('sends paired action tags to separate NAI character prompts in V2=%s',comicV2=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2};
  const actors=[{name:'甲',tag:'girl, source#hug, standing behind her',nl:''},{name:'乙',tag:'girl, target#hug, facing forward',nl:''}];
  const base='SFW, 2girls, comic, 1 panel, train station';
  const legacy=`<image>\n@page\n${base}\n@panel P1\nThis single panel fills the page.\n@character C1 甲\n${actors[0].tag}\n@character C2 乙\n${actors[1].tag}\n</image>`;
  const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:comicV2?base:legacy,characters:comicV2?actors:[],
   visualState:{complete:true,facts:'两人在站台相遇',changes:{}}}]}),batch.target.segments,1,1,batch.markerTargets);
  finalizeComicPlan(plan,entries);
  const saved=serializeImageTag(plan.images[0]);
  expect(saved).not.toMatch(/visualState|两人在站台相遇/);
  const image=parseImageTagContent(saved);
  const caption=(buildNaiParameters(nai,{prompt:image.tag,characters:image.characters,seed:42}).v4_prompt as any).caption;
  expect(caption.base_caption).not.toMatch(/source#|target#/);
  expect(caption.char_captions[0].char_caption).toContain('source#hug');
  expect(caption.char_captions[0].char_caption).not.toContain('target#hug');
  expect(caption.char_captions[1].char_caption).toContain('target#hug');
  expect(caption.char_captions[1].char_caption).not.toContain('source#hug');
 });

 for(const mode of ['standard','simple','fast'] as const)for(const comicV2 of [false,true]){
  it(`${mode} ${comicV2?'V2':'V1'} compiles structured costume metadata and keeps it out of other actors and the Base`,()=>{
   const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2,comicAnalysisMode:mode,naturalLanguage:false,comicPanelStyle:'universal',activeArtistId:'',undesiredContent:'',qualityTags:''};
   const cosplay={character:'Hero',work:'Example Work',costume:'Festival'},wardrobe='white jacket, blue trousers, black boots';
   const legacy=`<image>\n@page\nSFW, 2girls, comic, 1 panel\n@panel P1\nThis single panel fills the page. Upper body.\n@character C1 甲\ngirl, silver hair, upper body\n@outfit\nwhite jacket\n@wardrobe\n${wardrobe}\n@cosplay\n${JSON.stringify(cosplay)}\n@character C2 乙\ngirl, brown hair, upper body\n@outfit\nblue coat\n</image>`;
   const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:comicV2?'SFW, 2girls, comic, 1 panel, station':legacy,characters:comicV2?[{name:'甲',tag:'girl, silver hair, upper body',nl:'',wardrobe,outfit:'white jacket',cosplay},{name:'乙',tag:'girl, brown hair, upper body',nl:'',outfit:'blue coat'}]:[]}]}),batch.target.segments,1,1,batch.markerTargets);
   finalizeComicPlan(plan,entries);
   const saved=parseImageTagContent(serializeImageTag(plan.images[0])),caption=(buildNaiParameters(nai,{prompt:saved.tag,characters:saved.characters,seed:42}).v4_prompt as any).caption;
   expect(caption.base_caption).not.toMatch(/Hero|cosplay|white jacket|@wardrobe/);
   expect(caption.char_captions[0].char_caption).toContain("Hero's Festival outfit from Example Work.");
   expect(caption.char_captions[0].char_caption).not.toMatch(/black boots|blue trousers|red coat|@cosplay/);
   expect(caption.char_captions[1].char_caption).toContain('blue coat');expect(caption.char_captions[1].char_caption).not.toContain('Hero');
   expect(entries[0].fields.fandom).toBe('');
  });
  it(`${mode} ${comicV2?'V2':'V1'} sends a temporary cosplay costume only to its wearer with nl disabled`,()=>{
   const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2,comicAnalysisMode:mode,naturalLanguage:false,comicPanelStyle:'universal',activeArtistId:'',undesiredContent:'',qualityTags:''};
   // Synthetic outfit: verify source/version transport, not a canonical costume reconstruction.
   const outfit="cosplay, She is wearing Hero's Festival costume from Example Work., white jacket, blue leggings, white boots";
   const source=v1.replace('Medium shot.','Upper body.').replace('red coat\n@negative',outfit+'\n@negative');
   const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:comicV2?'SFW, 2girls, comic, 2 panels, station':source,characters:comicV2?[{name:'甲',tag:'girl, silver hair, upper body',nl:'',outfit,panel:'This is the upper right panel.'},{name:'乙',tag:'girl, brown hair, medium shot',nl:'',panel:'This is the lower main panel.'}]:[]}]}),batch.target.segments,1,1,batch.markerTargets);
   finalizeComicPlan(plan,entries);
   const saved=parseImageTagContent(serializeImageTag(plan.images[0]));
   const caption=(buildNaiParameters(nai,{prompt:saved.tag,characters:saved.characters,seed:42}).v4_prompt as any).caption;
   expect(caption.base_caption).not.toMatch(/Festival|cosplay|white jacket/);
   expect(caption.char_captions[0].char_caption).toContain("Hero's Festival costume from Example Work");
   expect(caption.char_captions[0].char_caption).toContain('white jacket');
   expect(caption.char_captions[0].char_caption).not.toMatch(/red coat|white boots|blue leggings/);
   expect(caption.char_captions[1].char_caption).toContain('blue coat');
   expect(caption.char_captions[1].char_caption).not.toMatch(/cosplay|Festival|white jacket/);
   expect(entries[0].fields.fandom).toBe('');expect(plan.changes).toEqual([]);
  });
  it(`${mode} ${comicV2?'V2':'V1'} preserves clothing, locations and exclusions through save/load and actual NAI assembly`,()=>{
   const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2,comicAnalysisMode:mode,comicPanelStyle:'universal',activeArtistId:'',undesiredContent:'',qualityTags:''};
   const plan=parseImagePlan(JSON.stringify({changes:[],images:[{...fields,tag:comicV2?'SFW, 2girls, comic, 2 panels, station':v1,characters:comicV2?names.map((name,i)=>({name,tag:'girl, medium shot, '+(i?'receiving a map':'holding a map'),nl:'',outfit:i?'blue coat':'red coat',negative:i?'red coat':'blue coat',panel:i?'This is the upper left panel.':'This is the upper right panel.'})):[]}]}),batch.target.segments,1,1,batch.markerTargets);
   for(const image of plan.images)image.tag=applyPositionedCharRefs(image.tag,entries,[],image.sourceLine,'tag',new Set()).text;
   finalizeComicPlan(plan,entries);
   const saved=parseImageTagContent(serializeImageTag(plan.images[0]));
   const params=buildNaiParameters(nai,{prompt:saved.tag,characters:saved.characters,seed:42});
   const positive=(params.v4_prompt as any).caption,negative=(params.v4_negative_prompt as any).caption;
   expect(positive.char_captions).toHaveLength(2);expect(negative.char_captions).toHaveLength(2);
   expect(positive.base_caption).not.toMatch(/red coat|blue coat|@character|@negative/);
   expect(positive.char_captions[0].char_caption).toContain('red coat');expect(positive.char_captions[1].char_caption).toContain('blue coat');
   expect(positive.char_captions.every((c:any)=>c.char_caption.includes('panel'))).toBe(true);
   expect(negative.char_captions.map((c:any)=>c.char_caption)).toEqual(['blue coat','red coat']);
  });
 }
 it('respects Medium limits without changing the selected model or injecting unsupported custom negatives',()=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full-medium',comicMode:true,comicV2:true};
  const params=buildNaiParameters(nai,{prompt:'SFW, 2girls, comic',characters:[{name:'甲',tag:'girl, red coat',nl:'',negative:'blue coat'}],seed:42});
  expect((params.v4_negative_prompt as any).caption.char_captions[0].char_caption).toBe('');
  expect(nai.model).toBe('nai-diffusion-5-full-medium');expect(params.steps).toBe(14);
 });
 it('changes only conflicting built-in negatives and preserves explicit artist/channel preferences',()=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2:true,activeArtistId:'',undesiredContent:'',qualityTags:''};
  const normal=buildNaiParameters(nai,{prompt:'SFW, comic, text',seed:42});expect(normal.negative_prompt).not.toContain('multiple views');
  expect(normal.negative_prompt).toMatch(/\btext\b/);
  const custom=buildNaiParameters({...nai,undesiredContent:'multiple views, text, my custom preference'},{prompt:'SFW, comic',seed:42});
  expect(custom.negative_prompt).toBe('multiple views, text, my custom preference');
 });
 it('removes old V1 narration, retaining layout and leaving exclusions out of positive captions',()=>{
  const nai:NaiSettings={...settings.nai,model:'nai-diffusion-5-full',comicMode:true,comicV2:false,activeArtistId:'',qualityTags:'my quality',undesiredContent:''};
  const prompt=v1.replace('2 panels\n@panel','2 panels\n@non_character\nnarration\nText: 车站。\n@panel');
  const params=buildNaiParameters(nai,{prompt,seed:42}),caption=(params.v4_prompt as any).caption;
  expect(caption.base_caption).toContain('my quality');expect(caption.base_caption).not.toMatch(/Text:|车站。/);expect(caption.base_caption).not.toContain('blue coat');
  expect(caption.char_captions[0].char_caption).not.toContain('blue coat');
 });
});
