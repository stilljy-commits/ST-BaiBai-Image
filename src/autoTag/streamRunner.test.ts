import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
const h=vi.hoisted(()=>({ctx:null as any,analyses:[] as any[],images:[] as any[],inlines:[] as any[],holdImageStart:false,saveWait:null as Promise<void>|null,profile:{nl:false,naiCharPrompts:true,lockedSize:null as string|null}}));
vi.mock('@/autoTag/streamInlinePreview',async importOriginal=>({...await importOriginal<typeof import('@/autoTag/streamInlinePreview')>(),StreamInlinePreview:class {
 snapshot:any;disposed=false;handoff=false;finished=false;
 constructor(public read:()=>any,public changed:()=>void){h.inlines.push(this);}
 refresh(){if(!this.disposed)this.snapshot=this.read();}
 has(id:string){return !this.disposed&&!!this.snapshot?.items.some((item:any)=>item.id===id);}
 beginHandoff(){this.handoff=true;return()=>{this.finished=true;};}
 dispose(){this.disposed=true;}
}}));
vi.mock('@/st/context',async importOriginal=>({...await importOriginal<typeof import('@/st/context')>(),getContext:()=>h.ctx}));
vi.mock('@/api/client',()=>({requestCompletion:(_c:unknown,m:any,o:any)=>new Promise<void>((resolve,reject)=>h.analyses.push({m,o,resolve,reject})),requestViaMainApi:(m:any,o:any)=>new Promise<void>((resolve,reject)=>h.analyses.push({m,o,resolve,reject}))}));
vi.mock('@/autoTag/prompt',()=>({autoTagProfile:()=>({...h.profile}),captureAutoTagEnvironment:()=>({profile:{...h.profile},backend:'nai',nai:JSON.parse(JSON.stringify(settings.nai))}),buildAutoTagMessages:async(_c:any,_f:any,o:any,_m:any,t:any,a:any,n:any,_p:any,_e:any,planning:any)=>[{role:'user',content:t.promptText,options:o,note:n,library:a,planning,analysisMode:_e.nai.comicAnalysisMode,targetFloor:_f}]}));
vi.mock('@/autoTag/bookMemory',()=>({readBookMemory:()=>null}));
vi.mock('@/autoTag/charAnchors',()=>({resolveCharAnchors:(entries:any[])=>({text:JSON.stringify(entries),entries}),applyPositionedCharRefs:(text:string)=>({text,unknown:[]})}));
vi.mock('@/state/charTags',()=>({CHAR_TAG_FIELDS:['sex','hair','eyes','fandom','outfit'],BBI_CHAR_EXTRA_KEY:'chars',charTagsBeforeFloor:()=>[],lockedCharTagNames:()=>new Set(),readCharTagFloorDelta:()=>null,makeCharTagFloorDelta:(x:any)=>x,recomputeCharTags:()=>{},createCharTagNewOp:(x:any,r:any)=>({...x,kind:'new',reason:r,at:Date.now()}),createCharTagSetOp:(name:any,field:any,value:any,reason:any)=>({kind:'set',name,field,value,reason,at:Date.now()}),emptyCharFields:()=>({}),applyCharTagOps:(entries:any[],ops:any[])=>[...entries,...ops.filter(op=>op.kind==='new').map(op=>({name:op.name,fields:op.fields,raw:op.raw,nl:op.nl,history:[]}))]}));
vi.mock('@/floor/hydrate',()=>({hydrateMessage:vi.fn()}));
vi.mock('@/floor/storage',async importOriginal=>({...await importOriginal<typeof import('@/floor/storage')>(),
  saveImageResult:vi.fn(async()=>{if(h.saveWait)await h.saveWait;return {};})}));
vi.mock('@/st/messageEdit',async importOriginal=>({ ...await importOriginal<typeof import('@/st/messageEdit')>(),ensureFloorRendered:vi.fn(async()=>true) }));
vi.mock('@/generate',()=>({captureGenerationSnapshot:()=>({backend:'nai',nai:{seed:42,model:'nai-diffusion-5-full'},status:{configured:true},comfy:{},orientation:'auto'}),decideSeed:()=>42,
  generateImage:(input:any,signal:any,progress:any={})=>new Promise((resolve,reject)=>{h.images.push({input,signal,progress,resolve,reject});if(!h.holdImageStart)progress.onStart?.();})}));
import { settings } from '@/state/settings';
import { STREAM_SCENE_SUBJECT_RULE } from './sceneRules';
import { beginStreamSession, feedStreamText, finishStreamInput, markStreamHostFinished, streamRecoveryTarget, reconcileStreamFloor, cancelStreamSessions, refreshStreamPreviews, invalidateStreamOwners, stopCurrentStream } from './streamRunner';
import { saveImageResult } from '@/floor/storage';
import { parseImageTags, parseImageTagContent, serializeImageTag } from '@/st/imageTagRegex';
import { cancelStreamSlot, registerStreamActions, retryStreamSlot, streamSlotState, updateStreamSlot } from '@/autoTag/streamState';
import { requestCardSlotTag } from '@/autoTag/runner';
import { generateSlot } from '@/floor/generateSlot';
import { clearAllGen, getGenRecord, slotKey } from '@/floor/genState';
import { readVisualArchive, saveVisualArchive } from '@/autoTag/visualArchive';
import { wardrobeId } from '@/comic/wardrobe';
const flush=async()=>{for(let i=0;i<35;i++)await Promise.resolve();};
const body='她打开门。\n[img: 门口相见]\n他交出钥匙。\n[img: 钥匙交接]';
const ai=(mes:string)=>({name:'Char',is_user:false,is_system:false,mes,send_date:'same-message',extra:{}});
function finishAnalysis(index:number,count?:number){const task=h.analyses[index];const ids=[...task.m[0].content.matchAll(/⟦(P\d+)⟧/g)].map((m:any)=>m[1]);
  const markers=[...task.m[0].note.matchAll(/图片 position 固定填 "(M\d+)"/g)].map((m:any)=>m[1]);const positions=markers.length?markers:ids;
  task.o.validate(JSON.stringify({images:Array.from({length:count ?? task.m[0].options.maxImages},(_,i)=>({position:positions[i%positions.length],tag:`scene_${index}_${i}`,nl:'',negative:'',characters:[],size:'portrait'})),changes:[]}));task.resolve();}
function finishImage(index:number){h.images[index].resolve({result:{url:`data:image/png;base64,image${index}`,filename:'fake.png',revoke:vi.fn()},seed:42,size:'portrait',backend:'nai',charactersApplied:false,meta:{backend:'nai'}});}
function previewDocument(){
  const hosts=new Map<string,any>();
  const element=()=>({id:'',style:{cssText:''},children:[] as any[],
    appendChild(child:any){this.children.push(child);if(child.id)hosts.set(child.id,child);return child;},
    replaceChildren(...children:any[]){this.children=children;},remove(){hosts.delete(this.id);}});
  vi.stubGlobal('document',{getElementById:(id:string)=>hosts.get(id)??null,createElement:()=>element(),body:element(),querySelector:()=>({querySelector:()=>null})});
  return hosts;
}
beforeEach(()=>{
  h.analyses=[];h.images=[];h.inlines=[];h.holdImageStart=false;h.saveWait=null;vi.clearAllMocks();
  h.profile={nl:false,naiCharPrompts:true,lockedSize:null};
  h.ctx={chat:[{name:'User',is_user:true,is_system:false,mes:'开始',send_date:'user'}],name1:'User',name2:'Char',getCurrentChatId:()=> 'A',chatMetadata:{},saveChat:vi.fn(async()=>{}),updateMessageBlock:vi.fn(),eventSource:{on:()=>{},emit:vi.fn()},eventTypes:{MESSAGE_EDITED:'edited',MESSAGE_UPDATED:'updated'}};
  settings.channels=[];settings.assignments.tagGen='';
  settings.enabled=true;settings.defaultBackend='nai';settings.nai.comicMode=false;settings.nai.comicAnalysisMode='standard';settings.nai.comicReasoningByModel={};
  Object.assign(settings.autoTag,{enabled:true,streamGen:true,streamPreview:false,streamInlinePreview:false,streamProgressivePages:false,autoGenerate:true,minImages:0,maxImages:2,retryCount:0,streamAnalysisConcurrency:2,streamAnalysisBatchSize:3});
  vi.stubGlobal('toastr',{warning:vi.fn(),info:vi.fn(),success:vi.fn(),error:vi.fn()});
  vi.stubGlobal('document',{getElementById:()=>null,querySelector:()=>({querySelector:()=>null})});
});
afterEach(()=>{cancelStreamSessions();clearAllGen();vi.unstubAllGlobals();});
const story=(count:number)=>Array.from({length:count},(_,i)=>`事件${i}发生。\n[img: 画面${i}]`).join('\n');
async function attachStory(text:string){h.ctx.chat.push(ai(text));await reconcileStreamFloor(1,'A');await flush();}
async function pendingStory(text=body){beginStreamSession('A');feedStreamText(text);await flush();await attachStory(text);}

describe('recover a failed card with one click',()=>{
 function setup(pending=false){
  useComicChannel();settings.autoTag.autoGenerate=false;
  const slot='failed-card';
  const old=serializeImageTag({tag:pending?'':'SFW, rejected-old-prompt',nl:'',negative:'',characters:[],size:'portrait',slotId:slot,
    ...(pending?{pending:'车站看地图'}:{})});
  const sibling=serializeImageTag({tag:'SFW, waiting at a bench',nl:'',negative:'',characters:[],size:'portrait',slotId:'sibling'});
  h.ctx.chat.push(ai('小雪在车站打开地图。\n'+old+'\n\n同伴在长椅旁等候。\n'+sibling));
  const owner={chatId:'A',swipeId:0,rawTag:old};
  const oldRetry=vi.fn(),cancel=vi.fn();
  updateStreamSlot(slot,{phase:'error',error:'previous failure'});
  registerStreamActions(slot,{retry:oldRetry,cancel});
  return {owner,slot,sibling,oldRetry,cancel};
 }
 it.each([true,false])('rebuilds only the targeted slot while avoiding duplicate calls, pending=%s',async pending=>{
  const {owner,slot,sibling,oldRetry,cancel}=setup(pending);
  const running=requestCardSlotTag(1,0,owner);
  expect(requestCardSlotTag(1,0,owner)).toBe(running);
  await flush();
  expect(h.analyses).toHaveLength(1);
  expect(h.images).toHaveLength(0);
  if(pending) expect(h.analyses[0].m[0].note).toContain('车站看地图');
  const task=h.analyses[0],position=task.m[0].content.match(/⟦(P\d+)⟧/)[1];
  task.o.validate(JSON.stringify({changes:[],images:[nativePage(position,{tag:'SFW, station, reading a map'})]}));task.resolve();
  await running;await flush();
  expect(cancel).toHaveBeenCalledOnce();
  expect(oldRetry).not.toHaveBeenCalled();
  expect(h.images).toHaveLength(1);
  expect(h.images[0].input.prompt).toBe('SFW, station, reading a map');
  const [newTag,other]=parseImageTags(h.ctx.chat[1].mes);
  expect(parseImageTagContent(newTag)).toMatchObject({tag:'SFW, station, reading a map',slotId:slot});
  expect(other).toBe(sibling);
  h.images[0].reject(Error('NAI unavailable'));await flush();
  expect(getGenRecord(slotKey('A',1,0,0,slot))?.phase).toBe('error');
  const redraw=generateSlot({chatId:'A',messageId:1,swipeId:0,seq:0,slotId:slot,tag:newTag,prompt:parseImageTagContent(newTag).tag});
  await flush();
  expect(h.analyses).toHaveLength(1);
  expect(h.images).toHaveLength(2);
  expect(h.images[1].input.prompt).toBe(h.images[0].input.prompt);
  finishImage(1);await redraw;
 });
 it('makes no NAI call if the new response is invalid and keeps both saved tags',async()=>{
  const {owner,slot,sibling,oldRetry,cancel}=setup(false);
  const running=requestCardSlotTag(1,0,owner);await flush();
  const task=h.analyses[0];
  try{task.o.validate('This is not JSON');}catch(error){task.reject(error);}
  await running;await flush();
  expect(h.analyses).toHaveLength(1);
  expect(h.images).toHaveLength(0);
  expect(parseImageTags(h.ctx.chat[1].mes)).toEqual([owner.rawTag,sibling]);
  expect(cancel).not.toHaveBeenCalled();
  expect(oldRetry).not.toHaveBeenCalled();
  cancelStreamSlot(slot);
 });
});

describe('real stream runner with fixed groups of three',()=>{
  it('releases a short final batch and starts NAI before any final floor or rendered event exists',async()=>{
    settings.autoTag.maxImages=10;beginStreamSession('A');feedStreamText(body);await flush();expect(h.analyses).toHaveLength(0);
    finishStreamInput();finishStreamInput();await flush();expect(h.analyses).toHaveLength(1);expect(h.ctx.chat).toHaveLength(1);
    finishAnalysis(0);await flush();expect(h.images).toHaveLength(2);expect(h.ctx.chat).toHaveLength(1);
  });
  it('recovers a completed matching floor without a rendered event, while preserving host streaming ownership',async()=>{
    settings.autoTag.maxImages=3;beginStreamSession('A');feedStreamText(story(3));finishStreamInput();
    h.ctx.chat.push(ai(story(3)));h.ctx.streamingProcessor={messageId:1,isFinished:false};expect(streamRecoveryTarget()).toBeNull();
    h.ctx.streamingProcessor.isFinished=true;expect(streamRecoveryTarget()).toBeNull(); // HTTP EOF is not final prose ownership.
    markStreamHostFinished();h.ctx.chat[1].mes=story(1);expect(streamRecoveryTarget()).toBeNull();
    h.ctx.chat[1].mes=story(3);expect(streamRecoveryTarget()).toBeNull(); // Host finalization still owns its writes.
    h.ctx.streamingProcessor=null;expect(streamRecoveryTarget()).toEqual({chatId:'A',floor:1,type:'normal'});
    await reconcileStreamFloor(1,'A');expect(streamRecoveryTarget()).toBeNull();expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);
  });
  it('does not recover a stopped, replaced, wrong-floor or wrong-chat generation',async()=>{
    beginStreamSession('A');feedStreamText(body);finishStreamInput();markStreamHostFinished();h.ctx.chat.push(ai(body));
    h.ctx.streamingProcessor={messageId:1,isFinished:true,isStopped:true};expect(streamRecoveryTarget()).toBeNull();
    h.ctx.streamingProcessor={messageId:2,isFinished:true};expect(streamRecoveryTarget()).toBeNull();
    h.ctx.streamingProcessor={messageId:1,isFinished:true};h.ctx.chat[1].mes='已经换成另一段故事';expect(streamRecoveryTarget()).toBeNull();
    h.ctx.chat[1].mes=body;h.ctx.getCurrentChatId=()=> 'B';expect(streamRecoveryTarget()).toBeNull();
  });
  it('recovers after the host releases its processor and ignores removed presentation markers',async()=>{
    const text='成年女主走进大厅并查看桌上的地图。\n[img: 查看地图]';beginStreamSession('A');feedStreamText(text);finishStreamInput();markStreamHostFinished();
    h.ctx.chat.push(ai('成年女主走进大厅并查看桌上的地图。'));h.ctx.streamingProcessor=null;
    expect(streamRecoveryTarget()).toEqual({chatId:'A',floor:1,type:'normal'});
    await reconcileStreamFloor(1,'A');expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(1);
  });
  it('shows queued until the NAI gate reports an actual request start',async()=>{
    h.holdImageStart=true;settings.autoTag.maxImages=3;
    beginStreamSession('A');feedStreamText(story(3));await flush();finishAnalysis(0);await flush();
    await attachStory(story(3));
    const id=parseImageTagContent(parseImageTags(h.ctx.chat[1].mes)[0]).slotId!;
    expect(streamSlotState(id)?.phase).toBe('queued');
    h.images[0].progress.onStart();expect(streamSlotState(id)?.phase).toBe('generating');
    finishImage(0);await flush();expect(saveImageResult).toHaveBeenCalled();
  });
  it.each(['standard','simple','fast'] as const)('carries the same female-subject rule through streamed %s analysis',async(mode)=>{
    Object.assign(settings.nai,{comicMode:true,comicV2:true,comicAnalysisMode:mode});
    settings.autoTag.maxImages=3;beginStreamSession('A');feedStreamText(story(3));await flush();
    expect(h.analyses).toHaveLength(1);expect(h.analyses[0].m[0].note).toContain(STREAM_SCENE_SUBJECT_RULE);
  });
  async function inlineStory(text=story(3),rendered=text){
    const hosts=previewDocument();hosts.set('chat',{querySelector:()=>({querySelector:()=>null})});
    settings.autoTag.streamInlinePreview=true;settings.autoTag.maxImages=3;
    beginStreamSession('A');h.ctx.chat.push(ai(rendered));h.ctx.streamingProcessor={messageId:1};feedStreamText(text);await flush();finishAnalysis(0);await flush();finishImage(0);await flush();
    return hosts;
  }
  it('keeps ready previews when the host collapses source paragraph whitespace',async()=>{
    const text=Array.from({length:3},(_,i)=>`事件${i}开始。\n\n成年旅人查看地图。\n[img: 画面${i}]`).join('\n');
    await inlineStory(text,text.replace(/\n{2,}/g,'\n'));
    expect(h.inlines[0].snapshot.items).toHaveLength(1);
    expect(h.ctx.chat[1].mes).toBe(text.replace(/\n{2,}/g,'\n'));
    expect(saveImageResult).not.toHaveBeenCalled();
  });
  it('still falls back when the story words change rather than just their whitespace',async()=>{
    const text=Array.from({length:3},(_,i)=>`事件${i}开始。\n\n成年旅人查看地图。\n[img: 画面${i}]`).join('\n');
    await inlineStory(text,text.replaceAll('查看地图','交出车票'));
    expect(h.inlines[0].snapshot.items).toHaveLength(0);
    expect(saveImageResult).not.toHaveBeenCalled();
  });
  it('accepts host removal of presentation tags and emphasis without ignoring earlier story edits',async()=>{
    const text=Array.from({length:3},(_,i)=>`<正文>事件${i}开始。**成年旅人**查看地图。</正文>\n[img: 画面${i}]`).join('\n');
    await inlineStory(text,text.replace(/<\/?正文>|\*\*/g,''));
    expect(h.inlines[0].snapshot.items).toHaveLength(1);
  });
  it('checks earlier words even when more than 160 unchanged characters follow them',async()=>{
    const text=Array.from({length:3},(_,i)=>`事件${i}开始。查看地图。${'成年旅人继续讨论路线。'.repeat(30)}\n[img: 画面${i}]`).join('\n');
    await inlineStory(text,text.replace('查看地图','交出车票'));
    expect(h.inlines[0].snapshot.items).toHaveLength(0);
  });
  it('projects only completed results before finalization without writing prose or requesting extra work',async()=>{
    await inlineStory();const inline=h.inlines[0];expect(inline.snapshot.items).toHaveLength(1);expect(inline.snapshot.items[0].ordinal).toBe(0);
    expect(h.ctx.chat[1].mes).toBe(story(3));expect(h.ctx.saveChat).not.toHaveBeenCalled();expect(saveImageResult).not.toHaveBeenCalled();expect(h.images).toHaveLength(3);expect(h.analyses).toHaveLength(1);
    await reconcileStreamFloor(1,'A');await flush();expect(inline.handoff&&inline.finished&&inline.disposed).toBe(true);
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(saveImageResult).toHaveBeenCalledTimes(1);
  });
  it('retains completed images when final cleanup removes only image markers',async()=>{
    const text=story(3);await inlineStory(text);finishImage(1);finishImage(2);await flush();
    h.ctx.chat[1].mes=text.replace(/\[img:[^\]]+\]/g,'');
    await reconcileStreamFloor(1,'A');await flush();
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(saveImageResult).toHaveBeenCalledTimes(3);expect(h.analyses).toHaveLength(1);
  });
  it('does not cancel previews when the host initializes the first swipe array',async()=>{
    const text=story(3);await inlineStory(text);
    h.ctx.chat[1].swipes=[text];h.ctx.chat[1].swipe_id=0;invalidateStreamOwners();
    expect(h.inlines[0].disposed).toBe(false);
    await reconcileStreamFloor(1,'A');await flush();expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(saveImageResult).toHaveBeenCalledOnce();
  });
  it('reuses a completed image when final formatting changes only marker whitespace',async()=>{
    const text=story(3);await inlineStory(text);finishImage(1);finishImage(2);await flush();
    h.ctx.chat[1].mes=text.replaceAll('[img: ','[img:');
    await reconcileStreamFloor(1,'A');await flush();
    expect(saveImageResult).toHaveBeenCalledTimes(3);expect(h.analyses).toHaveLength(1);expect(h.images).toHaveLength(3);
  });
  it('repairs a one-time final host overwrite before discarding completed previews',async()=>{
    const text=story(3);await inlineStory(text);finishImage(1);finishImage(2);await flush();
    h.ctx.eventSource.emit.mockImplementationOnce(async()=>{h.ctx.chat[1].mes=text;});
    await reconcileStreamFloor(1,'A');await flush();
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(saveImageResult).toHaveBeenCalledTimes(3);expect(h.analyses).toHaveLength(1);
  });
  it('prefers inline display if both options are set and can still switch to floating preview',async()=>{
    const hosts=await inlineStory();
    const floating = () => [...hosts.keys()].some(id => id.startsWith('bbi-preview-'));
    settings.autoTag.streamPreview=true;refreshStreamPreviews();expect(floating()).toBe(false);
    const first=h.inlines[0];settings.autoTag.streamInlinePreview=false;refreshStreamPreviews();expect(first.disposed).toBe(true);expect(floating()).toBe(true);
    settings.autoTag.streamInlinePreview=true;refreshStreamPreviews();expect(h.inlines).toHaveLength(2);expect(floating()).toBe(false);expect(h.images).toHaveLength(3);
  });
  it.each(['stop','chat','swipe','processor','delete'])('clears live ownership on %s and does not attach a late result elsewhere',async(action)=>{
    await inlineStory();const inline=h.inlines[0];
    if(action==='stop')stopCurrentStream();
    else if(action==='chat'){h.ctx.getCurrentChatId=()=> 'B';cancelStreamSessions('B');}
    else {if(action==='swipe'){h.ctx.chat[1].swipes=[story(3),'其他回答'];h.ctx.chat[1].swipe_id=1;}
      if(action==='processor')h.ctx.streamingProcessor={messageId:1};if(action==='delete')h.ctx.chat.pop();invalidateStreamOwners();}
    expect(inline.disposed).toBe(true);finishImage(1);await flush();expect(saveImageResult).not.toHaveBeenCalled();expect(h.inlines).toHaveLength(1);
  });
  it('falls back when the host exposes no trustworthy streaming owner',async()=>{
    await inlineStory();h.ctx.streamingProcessor=undefined;refreshStreamPreviews();expect(h.inlines[0].snapshot).toBeNull();expect(h.ctx.chat[1].mes).toBe(story(3));
  });
  it('freezes batch size for the current floor and applies a changed value on the next floor',async()=>{
    Object.assign(settings.autoTag,{maxImages:13,streamAnalysisBatchSize:5,streamAnalysisConcurrency:1});
    beginStreamSession('A');settings.autoTag.streamAnalysisBatchSize=2;
    feedStreamText(story(4));await flush();expect(h.analyses).toHaveLength(0);
    feedStreamText(story(13));await flush();expect(h.analyses[0].m[0].options.maxImages).toBe(5);
    finishAnalysis(0);await flush();expect(h.analyses[1].m[0].options.maxImages).toBe(5);
    finishAnalysis(1);await flush();expect(h.analyses).toHaveLength(2);
    await attachStory(story(13));expect(h.analyses[2].m[0].options.maxImages).toBe(3);
    finishAnalysis(2);await flush();expect(h.images).toHaveLength(13);expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(13);
    h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续'});beginStreamSession('A');feedStreamText(story(2));await flush();
    expect(h.analyses[3].m[0].options.maxImages).toBe(2);finishAnalysis(3);await flush();
  });
  it('does not dispatch a fourth image from a word-count footer or use its text for gap filling',async()=>{
    Object.assign(settings.autoTag,{maxImages:21,minImages:3});
    const footer='\n【正文回答字数统计】\n'+('本轮正文约6000字。'.repeat(180))+'\n[img: 旅人挥手]';
    const text=story(3)+footer;beginStreamSession('A');feedStreamText(text);await flush();
    expect(h.analyses).toHaveLength(1);expect(h.analyses[0].m[0].content).not.toContain('6000');
    finishAnalysis(0);await flush();await attachStory(text);
    expect(h.analyses).toHaveLength(1);expect(h.images).toHaveLength(3);expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(h.ctx.chat[1].mes).toContain(footer);
  });
  it('keeps simple mode for all batches in a run and uses a changed setting on the next run',async()=>{
    Object.assign(settings.nai,{comicMode:true,comicV2:true,comicAnalysisMode:'simple'});
    Object.assign(settings.autoTag,{maxImages:6,streamAnalysisConcurrency:1});
    beginStreamSession('A');settings.nai.comicAnalysisMode='standard';
    feedStreamText(story(6));await flush();
    expect(h.analyses[0].m[0].analysisMode).toBe('simple');
    expect(h.analyses[0].m[0].note).toContain('细节按简单模式取舍');
    expect(h.analyses[0].m[0].note).not.toContain('全部逐图自检');
    finishAnalysis(0);await flush();finishAnalysis(1);await flush();await attachStory(story(6));
    expect(h.analyses.map(task=>task.m[0].options.maxImages)).toEqual([3,3]);
    expect(h.analyses[1].m[0].analysisMode).toBe('simple');
    expect(h.images).toHaveLength(6);expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(6);
    h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续'});
    beginStreamSession('A');feedStreamText(story(3));await flush();
    expect(h.analyses[2].m[0].analysisMode).toBe('standard');
    expect(h.analyses[2].m[0].note).toContain('全部逐图自检');
  });
  it('keeps simple instructions for a short single-image tail',async()=>{
    Object.assign(settings.nai,{comicMode:true,comicV2:false,comicAnalysisMode:'simple'});
    beginStreamSession('A');feedStreamText(story(1));await flush();expect(h.analyses).toHaveLength(0);
    await attachStory(story(1));expect(h.analyses[0].m[0].note).toContain('细节按简单模式取舍');
    finishAnalysis(0);await flush();expect(h.images).toHaveLength(1);
  });
  it.each([1,2,3,5])('waits for story completion when fewer than three markers arrive at limit %s',async(maxImages)=>{
    settings.autoTag.maxImages=maxImages;const text=story(Math.min(2,maxImages));
    beginStreamSession('A');feedStreamText(text);await flush();expect(h.analyses).toHaveLength(0);
    await attachStory(text);expect(h.analyses).toHaveLength(1);
    expect(h.analyses[0].m[0].options).toMatchObject({minImages:Math.min(2,maxImages),maxImages:Math.min(2,maxImages)});
    finishAnalysis(0);await flush();expect(h.images).toHaveLength(Math.min(2,maxImages));
  });
  it('uses 3+2 for a 3-5 range and does not dispatch its short tail before story completion',async()=>{
    Object.assign(settings.autoTag,{minImages:3,maxImages:5,streamAnalysisConcurrency:1});
    beginStreamSession('A');feedStreamText(story(2));await flush();expect(h.analyses).toHaveLength(0);
    feedStreamText(story(3));await flush();expect(h.analyses[0].m[0].options.maxImages).toBe(3);
    finishAnalysis(0);await flush();feedStreamText(story(5));await flush();expect(h.analyses).toHaveLength(1);
    await attachStory(story(5));expect(h.analyses[1].m[0].options).toMatchObject({minImages:2,maxImages:2});
    finishAnalysis(1);await flush();expect(h.analyses).toHaveLength(2);expect(h.images).toHaveLength(5);
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(5);
  });
  it('starts at the third marker at a 5-21 range and analyzes nine as 3+3+3',async()=>{
    Object.assign(settings.autoTag,{minImages:5,maxImages:21,streamAnalysisConcurrency:1});
    beginStreamSession('A');feedStreamText(story(2));await flush();expect(h.analyses).toHaveLength(0);
    feedStreamText(story(3));await flush();expect(h.analyses[0].o.source).toBe('流式配图 · 合并3张');
    feedStreamText(story(9));finishAnalysis(0);await flush();finishAnalysis(1);await flush();
    expect(h.analyses.map(task=>task.m[0].options.maxImages)).toEqual([3,3,3]);
    await attachStory(story(9));finishAnalysis(2);await flush();
    expect(h.analyses).toHaveLength(3);expect(h.images).toHaveLength(9);expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(9);
  });
  it('never starts on draft markers or reuses a draft segment for an identical final marker',async()=>{
    settings.autoTag.maxImages=21;
    const draft='<draft>\n'+Array.from({length:3},(_,i)=>`草稿计划${i}。\n[img: 画面${i}]`).join('\n')+'\n';
    beginStreamSession('A');feedStreamText(draft);await flush();expect(h.analyses).toHaveLength(0);
    const text=draft+'</draft>\n<now_plot>\n'+story(3)+'\n</now_plot>';
    feedStreamText(text);await flush();expect(h.analyses).toHaveLength(1);
    expect(h.analyses[0].m[0].content).not.toMatch(/草稿|now_plot/);
    for(let i=0;i<3;i++)expect(h.analyses[0].m[0].content).toContain(`事件${i}发生。`);
    finishAnalysis(0);await flush();await attachStory(text);
    expect(h.ctx.chat[1].mes.startsWith(draft+'</draft>')).toBe(true);
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);expect(h.analyses).toHaveLength(1);
  });
  it('closes the streaming preview at attachment while uploads are blocked and keeps late images inline',async()=>{
    const hosts=previewDocument();settings.autoTag.streamPreview=true;settings.autoTag.maxImages=3;
    beginStreamSession('A');feedStreamText(story(3));await flush();finishAnalysis(0);await flush();finishImage(0);await flush();
    expect(hosts.size).toBe(1);let release!:()=>void;h.saveWait=new Promise<void>(resolve=>{release=resolve;});
    await attachStory(story(3));expect(hosts.size).toBe(0);
    finishImage(1);finishImage(2);await flush();expect(hosts.size).toBe(0);
    release();await flush();expect(saveImageResult).toHaveBeenCalledTimes(3);
  });
  it('preserves inline saving retry without leaving a preview when storage fails',async()=>{
    const hosts=previewDocument();settings.autoTag.streamPreview=true;
    await pendingStory(story(1));finishAnalysis(0);await flush();
    vi.mocked(saveImageResult).mockRejectedValueOnce(new Error('temporary storage failure'));
    finishImage(0);await flush();expect(hosts.size).toBe(0);
    const slot=parseImageTagContent(parseImageTags(h.ctx.chat[1].mes)[0]).slotId;
    expect(streamSlotState(slot)?.phase).toBe('error');expect(retryStreamSlot(slot)).toBe(true);
    await flush();expect(saveImageResult).toHaveBeenCalledTimes(2);expect(hosts.size).toBe(0);
  });
  it('clears a disabled preview and restores it only during prose streaming',async()=>{
    const hosts=previewDocument();settings.autoTag.streamPreview=true;settings.autoTag.maxImages=3;
    beginStreamSession('A');feedStreamText(story(3));await flush();finishAnalysis(0);await flush();finishImage(0);await flush();
    expect(hosts.size).toBe(1);settings.autoTag.streamPreview=false;refreshStreamPreviews();expect(hosts.size).toBe(0);
    settings.autoTag.streamPreview=true;refreshStreamPreviews();expect(hosts.size).toBe(1);cancelStreamSessions();expect(hosts.size).toBe(0);
  });
  it('reuses immutable new profiles in the next batch without carrying later temporary outfits backwards',async()=>{
    Object.assign(settings.autoTag,{maxImages:6,streamAnalysisConcurrency:1});
    beginStreamSession('A');feedStreamText(story(6));await flush();
    h.analyses[0].o.validate(JSON.stringify({images:[1,2,3].map(i=>({position:`P${i}`,tag:`scene${i}`})),changes:[
      {name:'小雪',field:'new',fields:{sex:'1girl',hair:'silver hair',eyes:'red eyes'},position:'P1',reason:'first appearance'},
      {name:'小雪',field:'outfit',value:'red coat',position:'P1',reason:'temporary outfit'},
    ]}));h.analyses[0].resolve();await flush();
    expect(h.analyses[1].m[0].library).toContain('silver hair');expect(h.analyses[1].m[0].library).not.toContain('red coat');
    expect(h.analyses[1].m[0].note).toContain('段外出现但未进入本次目标段落');
  });
  it('aborts a shared short-tail request only when all its member slots are cancelled',async()=>{
    await pendingStory();const slots=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent),task=h.analyses[0];
    expect(cancelStreamSlot(slots[0].slotId)).toBe(true);expect(task.o.signal.aborted).toBe(false);
    expect(cancelStreamSlot(slots[1].slotId)).toBe(true);expect(task.o.signal.aborted).toBe(true);
    task.reject(new DOMException('cancelled','AbortError'));await flush();expect(h.images).toHaveLength(0);
  });
  it('keeps the host DOM and character metadata intact when late tags and an image finish',async()=>{
    await pendingStory(story(1));expect(h.ctx.updateMessageBlock).toHaveBeenCalledOnce();
    h.analyses[0].o.validate(JSON.stringify({images:[{position:'P1',tag:'doorway',characters:[],size:'portrait'}],
      changes:[{name:'她',field:'new',fields:{sex:'1girl',hair:'black hair',eyes:'blue eyes'},position:'P1',reason:'first appearance'}]}));
    h.analyses[0].resolve();await flush();const saves=h.ctx.saveChat.mock.calls.length,ops=JSON.stringify(h.ctx.chat[1].extra.chars);
    expect(ops).toContain('black hair');finishImage(0);await flush();expect(saveImageResult).toHaveBeenCalledOnce();
    expect(h.ctx.saveChat).toHaveBeenCalledTimes(saves);expect(JSON.stringify(h.ctx.chat[1].extra.chars)).toBe(ops);
    expect(h.ctx.updateMessageBlock).toHaveBeenCalledOnce();expect(h.ctx.eventSource.emit.mock.calls).toHaveLength(2);
  });
  it('maps reversed batch results and out-of-order image completion to their original slots',async()=>{
    settings.autoTag.maxImages=3;beginStreamSession('A');feedStreamText(story(3));await flush();
    h.analyses[0].o.validate(JSON.stringify({images:[{position:'P3',tag:'third'},{position:'P1',tag:'first'},{position:'P2',tag:'second'}],changes:[]}));
    h.analyses[0].resolve();await flush();expect(h.images.map(image=>image.input.prompt)).toEqual(['first','second','third']);
    await attachStory(story(3));const slots=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent);
    finishImage(2);await flush();expect(vi.mocked(saveImageResult).mock.calls[0][7]?.slotId).toBe(slots[2].slotId);
    expect(h.ctx.updateMessageBlock).toHaveBeenCalledOnce();
  });
  it('allows a later analysis batch to complete first while retaining slot identities',async()=>{
    settings.autoTag.maxImages=6;beginStreamSession('A');feedStreamText(story(6));await flush();expect(h.analyses).toHaveLength(2);
    await attachStory(story(6));const slots=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent);
    finishAnalysis(1);await flush();finishImage(0);await flush();
    expect(vi.mocked(saveImageResult).mock.calls[0][7]?.slotId).toBe(slots[3].slotId);
    finishAnalysis(0);await flush();expect(h.images).toHaveLength(6);expect(h.analyses).toHaveLength(2);
  });
  it('falls back only a malformed batch through individual requests without bypassing concurrency',async()=>{
    Object.assign(settings.autoTag,{maxImages:6,streamAnalysisConcurrency:1});
    beginStreamSession('A');feedStreamText(story(6));await flush();const task=h.analyses[0];
    expect(()=>task.o.validate(JSON.stringify({images:[1,2,3].map(()=>({position:'P1',tag:'wrong'})),changes:[]}))).toThrow(/重复/);
    task.reject(new Error('invalid batch'));await flush();expect(h.analyses).toHaveLength(2);
    for(let i=1;i<=3;i++){expect(h.analyses[i].m[0].options.maxImages).toBe(1);finishAnalysis(i);await flush();}
    expect(h.analyses).toHaveLength(5);expect(h.analyses[4].m[0].options.maxImages).toBe(3);
    finishAnalysis(4);await flush();expect(h.images).toHaveLength(6);
  });
  it('reserves every final pending slot before analysis returns',async()=>{
    await pendingStory();const slots=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent);
    expect(slots).toHaveLength(2);expect(slots.every(slot=>slot.pending)).toBe(true);expect(slots[0].slotId).not.toBe(slots[1].slotId);
    finishAnalysis(0);await flush();finishImage(1);await flush();expect(vi.mocked(saveImageResult).mock.calls[0][7]?.slotId).toBe(slots[1].slotId);
    finishImage(0);await flush();expect(saveImageResult).toHaveBeenCalledTimes(2);
    expect(parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent).map(slot=>slot.slotId)).toEqual(slots.map(slot=>slot.slotId));
  });
  it('writes tags without generating images when automatic image generation is disabled',async()=>{
    settings.autoTag.autoGenerate=false;await pendingStory();finishAnalysis(0);await flush();
    expect(h.images).toHaveLength(0);expect(saveImageResult).not.toHaveBeenCalled();
    expect(parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent).every(slot=>!slot.pending&&!!slot.tag)).toBe(true);
  });
  it('shares one budget across repeated cumulative feeds and identical intentions',async()=>{
    const text='第一处相见。\n[img: 相见]\n第二处相见。\n[img: 相见]\n第三处相见。\n[img: 相见]';
    beginStreamSession('A');feedStreamText(text);feedStreamText(text);await flush();expect(h.analyses).toHaveLength(0);
    await attachStory(text);expect(h.analyses).toHaveLength(1);finishAnalysis(0);await flush();
    const slots=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent);expect(slots).toHaveLength(2);expect(new Set(slots.map(slot=>slot.slotId)).size).toBe(2);
    expect(h.ctx.chat[1].mes).not.toContain('[img:');expect(h.images).toHaveLength(2);
  });
  it('supplements only missing slots after marker analysis and shares newly established profiles',async()=>{
    Object.assign(settings.autoTag,{minImages:2,maxImages:5,streamAnalysisConcurrency:1});
    const text='小雪开门。\n[img: 门口]\n小雪把钥匙交给他。';await pendingStory(text);
    const original=parseImageTagContent(parseImageTags(h.ctx.chat[1].mes)[0]).slotId;
    h.analyses[0].o.validate(JSON.stringify({images:[{position:'P1',tag:'doorway'}],changes:[{name:'小雪',field:'new',fields:{sex:'1girl',hair:'silver hair',eyes:'red eyes'},position:'P1',reason:'first appearance'}]}));
    h.analyses[0].resolve();await flush();expect(h.analyses).toHaveLength(2);expect(h.images).toHaveLength(1);
    expect(h.analyses[1].m[0].options).toMatchObject({minImages:1,maxImages:1});expect(h.analyses[1].m[0].library).toContain('silver hair');
    expect(h.analyses[0].m[0].planning).toBe('fixed-markers');expect(h.analyses[1].m[0].planning).toBe('select-scenes');
    expect(h.analyses[1].m[0].note).toContain(STREAM_SCENE_SUBJECT_RULE);
    expect(h.analyses[1].o.source).toBe('流式配图 · 文末补充');finishAnalysis(1,1);await flush();
    const ids=parseImageTags(h.ctx.chat[1].mes).map(parseImageTagContent).map(slot=>slot.slotId);expect(ids).toHaveLength(2);expect(ids).toContain(original);
  });
  it('does not save a late image into another chat',async()=>{
    await pendingStory(story(1));finishAnalysis(0);await flush();h.ctx.getCurrentChatId=()=> 'B';cancelStreamSessions('B');
    finishImage(0);await flush();expect(saveImageResult).not.toHaveBeenCalled();
  });
  it('keeps a completed floor running when the next prose generation begins in the same chat',async()=>{
    await pendingStory(story(1));finishAnalysis(0);await flush();beginStreamSession('A');finishImage(0);await flush();
    expect(saveImageResult).toHaveBeenCalledOnce();expect(vi.mocked(saveImageResult).mock.calls[0][0]).toBe(1);
  });
  it('frees rewritten final markers without generating a stale image or losing surviving batch members',async()=>{
    settings.autoTag.maxImages=3;beginStreamSession('A');feedStreamText(story(3));await flush();
    const final=story(3).replace('[img: 画面2]','[img: 重写画面]');await attachStory(final);expect(h.analyses).toHaveLength(2);
    finishAnalysis(0);finishAnalysis(1);await flush();expect(h.images).toHaveLength(3);
    for(let i=0;i<3;i++)finishImage(i);await flush();expect(saveImageResult).toHaveBeenCalledTimes(3);
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);
  });
  it('counts existing images against the whole-floor limit when continuing prose',async()=>{
    const existing='<bbi_image><tag>old scene</tag><size>portrait</size></bbi_image>';
    h.ctx.chat.push(ai('原文。\n'+existing));beginStreamSession('A','continue');const more='续写。\n[img: 续写一]\n后续。\n[img: 续写二]';
    feedStreamText(more);await flush();expect(h.analyses).toHaveLength(0);h.ctx.chat[1].mes+='\n'+more;
    await reconcileStreamFloor(1,'A');await flush();expect(h.analyses).toHaveLength(1);expect(h.analyses[0].m[0].options.maxImages).toBe(1);
    expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(2);expect(h.ctx.chat[1].mes).toContain(existing);
  });
  it('uses frozen language and orientation settings for late model results',async()=>{
    h.profile.lockedSize='landscape';await pendingStory(story(1));h.profile.nl=true;h.profile.lockedSize=null;
    h.analyses[0].o.validate(JSON.stringify({images:[{position:'P1',tag:'doorway',nl:'Unexpected natural language',size:'portrait',characters:[{name:'她',tag:'girl, opening door',nl:'Extra description'}]}],changes:[]}));
    h.analyses[0].resolve();await flush();expect(h.images[0].input).toMatchObject({nl:'',size:'landscape',characters:[{name:'她',tag:'girl, opening door',nl:''}]});
  });
  it('does not request more images for a long gap after the minimum is met',async()=>{
    settings.autoTag.maxImages=5;const text='她开门。\n[img: 门口]\n'+'两人走过街道并进入车站。'.repeat(140);
    await pendingStory(text);finishAnalysis(0);await flush();expect(h.analyses).toHaveLength(1);expect(h.images).toHaveLength(1);
  });
  it('ignores long metadata and its markers',async()=>{
    Object.assign(settings.autoTag,{maxImages:6});
    const metadata='<summary>\n'+('已经叙述过的摘要。'.repeat(220))+'\n[img: 摘要伪标记]\n</summary>\n<action>\n[img: 选项伪标记]\n</action>\n<UpdateVariable>\n'+('变量更新。'.repeat(220))+'\n</UpdateVariable>';
    const text=story(3)+'\n两人结束散步。\n'+metadata;
    beginStreamSession('A');feedStreamText(text);await flush();expect(h.analyses).toHaveLength(1);
    await attachStory(text);finishAnalysis(0);await flush();expect(h.analyses).toHaveLength(1);
    expect(h.images).toHaveLength(3);expect(parseImageTags(h.ctx.chat[1].mes)).toHaveLength(3);
    expect(h.ctx.chat[1].mes).toContain(metadata);
  });
  it('excludes metadata from required supplements and keeps the caller request exactly at the missing minimum',async()=>{
    Object.assign(settings.autoTag,{minImages:2,maxImages:5});
    const text='她开门。\n[img: 门口]\n两人来到广场。\n<summary>摘要不得选图。</summary>\n<UpdateVariable>变量不得选图。</UpdateVariable>';
    await pendingStory(text);finishAnalysis(0);await flush();expect(h.analyses).toHaveLength(2);
    expect(h.analyses[1].m[0].options).toMatchObject({minImages:1,maxImages:1});
    expect(h.analyses[1].m[0].content).toContain('来到广场');expect(h.analyses[1].m[0].content).not.toMatch(/摘要不得|变量不得/);
  });
  it('keeps earlier continuity facts without repeating the complete current batch in its task note',async()=>{
    Object.assign(settings.autoTag,{maxImages:6,streamAnalysisConcurrency:1});
    const text='她穿白裙，持钥匙。\n[img: 钥匙]\n她走过街道。\n[img: 街道]\n她来到车站。\n[img: 车站]\n她用钥匙推开车站的门。\n[img: 推门]\n他跟上来。\n[img: 同行]\n两人入内。\n[img: 入内]';
    beginStreamSession('A');feedStreamText(text);await flush();finishAnalysis(0);await flush();const request=h.analyses[1].m[0];
    expect(request.content).toContain('她用钥匙推开车站的门。');expect(request.note).toContain('她穿白裙，持钥匙。');expect(request.note).not.toContain('她用钥匙推开车站的门。');
  });
});

function useComicChannel(){
 Object.assign(settings.nai,{comicMode:true,comicV2:true,comicAnalysisMode:'fast',comicPanelStyle:'universal',comicExtraRules:'',comicNsfwRules:false});
 settings.channels=[{id:'compact',name:'test',provider:'openai',url:'https://api.deepseek.com/v1',key:'dummy',model:'deepseek-flash',temperature:1,maxTokens:2048,timeoutSec:60,stream:false,excludeParams:[],reasoningEffort:'max'}];
 settings.assignments.tagGen='compact';Object.assign(settings.autoTag,{maxImages:6,minImages:0,streamAnalysisConcurrency:1});
}
const nativePage=(position:string,extra:any={})=>({position,tag:'SFW, 1girl, comic, 1 panel',characters:[],...extra});
const snowProfile=(extra:any={})=>({name:'小雪',field:'new',sex:'girl',hair:'black hair',eyes:'blue eyes',position:'P1',...extra});
describe('source ordered costume completion before NAI',()=>{
 it.each(['standard','simple','fast'] as const)('passes confirmed source fields to the next %s batch without waiting for NAI',async mode=>{
  useComicChannel();settings.nai.comicAnalysisMode=mode;
  beginStreamSession('A');feedStreamText(Array.from({length:6},(_,i)=>'小雪事件'+i+'发生。\n[img: 画面'+i+']').join('\n'));await flush();
  expect(h.analyses[0].m[0].note).toContain('【程序已确认cosplay来源】{}');
  const cosplay={character:'Hero',work:'Example Work',costume:'Festival'};
  const raw={changes:[],images:['M1','M2','M3'].map((position,i)=>({position,tag:'SFW, 1girl, comic, 1 panel',characters:[{name:'小雪',tag:'girl, black hair, standing',outfit:'white jacket',panel:'This single panel fills the page.',nl:'',...(!i?{cosplay}:{})}],nl:'',negative:'',size:'portrait'}))};
  h.analyses[0].o.validate(JSON.stringify(raw));h.analyses[0].resolve();await flush();
  expect(h.images).toHaveLength(3);expect(h.analyses).toHaveLength(2);
  const note=h.analyses[1].m[0].note,stored=JSON.parse(note.match(/【程序已确认cosplay来源】([^\n]+)/)![1]);
  expect(stored.小雪).toEqual({character:'Hero',work:'Example Work',costume:'Festival'});
  expect(note).toContain('不是省略许可');
 });
 for(const mode of ['standard','simple','fast'] as const)for(const v2 of [true,false]){
  it(`${mode} V2=${v2} repairs a later batch that finished before the first cosplay source`,async()=>{
   useComicChannel();Object.assign(settings.nai,{comicAnalysisMode:mode,comicV2:v2});settings.autoTag.streamAnalysisConcurrency=2;
   beginStreamSession('A');feedStreamText(Array.from({length:6},(_,i)=>'小雪事件'+i+'发生。\n[img: 画面'+i+']').join('\n'));await flush();expect(h.analyses).toHaveLength(2);
   const response=(first:boolean)=>{
    const cosplay={character:'Hero',work:'Example Work',costume:'Festival'};
    return JSON.stringify({changes:[],images:['M1','M2','M3'].map((position,i)=>({position,tag:v2?'SFW, 1girl, comic, 1 panel, This single panel fills the page. Medium shot.':
     '<image>\n@page\nSFW, 1girl, comic\n@panel P1\nThis single panel fills the page. Medium shot.\n@character C1 小雪\ngirl, black hair, standing\n@outfit\nwhite jacket'+(first&&!i?'\n@cosplay\n'+JSON.stringify(cosplay):'')+'\n</image>',nl:'',negative:'',size:'portrait',
     characters:v2?[{name:'小雪',tag:'girl, black hair, standing',panel:'This single panel fills the page.',outfit:'white jacket',nl:'',...(first&&!i?{cosplay}:{})}]:[]}))});
   };
   h.analyses[1].o.validate(response(false));h.analyses[1].resolve();await flush();expect(h.images).toHaveLength(0);
   h.analyses[0].o.validate(response(true));h.analyses[0].resolve();await flush();expect(h.images).toHaveLength(6);
   expect(h.analyses).toHaveLength(2); // Local completion does not issue extra model requests.
   for(const image of h.images){const text=v2?image.input.characters[0].tag:image.input.prompt;expect(text).toContain("Hero's Festival outfit from Example Work.");}
  });
 }
});
it.each(['standard','simple','fast'] as const)('uses an actual saved outfit lock in %s streaming',async mode=>{
  useComicChannel();settings.nai.comicAnalysisMode=mode;settings.autoTag.streamAnalysisBatchSize=1;
  const previous=ai('小雪穿黑色牛仔裤站在门口。');
  h.ctx.chat.push(previous);
  const basis=readVisualArchive(h.ctx.chat,1,[]).basis, pinned='blue corduroy trousers';
  await saveVisualArchive(1,'A',previous,null,[],basis,[],{小雪:{outfit:'black jeans'}});
  expect(await saveVisualArchive(1,'A',previous,null,[],basis,[],{小雪:{outfit:pinned}},
    {小雪:{configuration:pinned,wear:{}}})).toBe(true);
  expect(readVisualArchive(h.ctx.chat,2,[]).outfitLocks.小雪).toBe(pinned);
  // The host or another extension can replace a floor's message-level extras.
  previous.extra={};
  h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续'});
  const advanced=readVisualArchive(h.ctx.chat,3,[],undefined,{includePending:false});
  expect(advanced.outfitLocks.小雪).toBe(pinned);
  expect(advanced.changes.小雪.outfit).toBe(pinned);
  const target='小雪走过车站。\n[img: 车站全身]';
  beginStreamSession('A');feedStreamText(target);await flush();
  const task=h.analyses[0], panel='This is the main panel.';
  expect(task.m[0].note).toContain('本聊天锁定衣着');
  expect(task.m[0].note).toContain(pinned);
  task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
    tag:panel+' Full body.',characters:[{name:'小雪',panel,tag:'girl, full body, black jeans',wardrobe:'black jeans'}],
  })]}));task.resolve();await flush();
  expect(h.images[0].input.characters[0].tag).toContain(pinned);
  expect(h.images[0].input.characters[0].tag).not.toContain('black jeans');
});

it.each(['standard','simple','fast'] as const)('sends a saved appearance lock through %s without clobbering other people or traits',async mode=>{
  useComicChannel();settings.nai.comicAnalysisMode=mode;settings.autoTag.streamAnalysisBatchSize=1;
  const previous=ai('小雪在门边等候。');
  h.ctx.chat.push(previous,{name:'User',is_user:true,is_system:false,mes:'继续'});
  const basis=readVisualArchive(h.ctx.chat,1,[]).basis;
  expect(await saveVisualArchive(1,'A',previous,null,[],basis,[],undefined,undefined,
    {小雪:{hair:'long black hair',eyes:'amber eyes',extra:'frameless glasses'}})).toBe(true);
  // Reopening the chat reloads its persisted settings and may replace the message object.
  h.ctx.chatMetadata=JSON.parse(JSON.stringify(h.ctx.chatMetadata));
  h.ctx.chat[1]={...previous,extra:{}};
  beginStreamSession('A');feedStreamText('小雪和同伴并肩挥手去车站。\n[img: 车站并肩挥手]');await flush();
  const task=h.analyses[0],panel='This is the main panel.';
  expect(task.m[0].note).toContain('【本聊天锁定外观】{"小雪":{"hair":"long black hair","eyes":"amber eyes","extra":"frameless glasses"}}');
  task.o.validate(JSON.stringify({changes:[
    {name:'小雪',position:'P1',field:'hair',value:'short blonde hair'},
    {name:'小雪',position:'P1',field:'skin',value:'tan skin'},
  ],images:[nativePage('M1',{tag:panel+' Full body.',characters:[
    {name:'小雪',panel,tag:'girl, short blonde hair, green eyes, sunglasses, waving, smiling, red coat, tan skin'},
    {name:'同伴',panel,tag:'girl, short blonde hair, green eyes, sunglasses, gray coat'},
  ]})]}));task.resolve();await flush();
  expect(h.analyses).toHaveLength(1);expect(h.images).toHaveLength(1);
  const [locked,unlocked]=h.images[0].input.characters;
  expect(locked.tag).toMatch(/waving, smiling, red coat, tan skin, long black hair, amber eyes, frameless glasses/);
  expect(locked.tag).not.toMatch(/short blonde hair|green eyes|sunglasses/);
  expect(unlocked.tag).toMatch(/short blonde hair, green eyes, sunglasses, gray coat/);
});

it.each(['standard','simple','fast'] as const)('saves and renders a changed wear state on locked clothing in %s',async mode=>{
  useComicChannel();settings.nai.comicAnalysisMode=mode;settings.autoTag.streamAnalysisBatchSize=1;
  const coat='red wool coat with brass buttons', outfit=coat+', white turtleneck';
  const previous=ai('小雪穿红外套站在门口。');
  h.ctx.chat.push(previous);
  await saveVisualArchive(1,'A',previous,null,[],readVisualArchive(h.ctx.chat,1,[]).basis,[],
    {小雪:{outfit}},{小雪:{configuration:outfit,wear:{}}});
  h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续'});
  const text='小雪把红外套半脱到肩下。\n[img: 小雪半脱外套]';
  beginStreamSession('A');feedStreamText(text);await flush();
  h.ctx.chat.push(ai(text));await reconcileStreamFloor(3,'A');await flush();
  const task=h.analyses[0],panel='This is the main panel.';
  expect(task.m[0].note).toContain(wardrobeId(coat));
  task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
    tag:panel+' Full body.',characters:[{name:'小雪',panel,tag:'girl, full body, black jacket',
      wardrobe:'black jacket',wear:{coat:{fit:'half off her shoulders'}}}],
  })]}));task.resolve();await flush();
  expect(h.analyses).toHaveLength(1);
  expect(h.images[0].input.characters[0].tag).toContain(coat+' half off her shoulders');
  expect(h.images[0].input.characters[0].tag).not.toContain('black jacket');
  expect(readVisualArchive(h.ctx.chat,4,[]).changes.小雪).toMatchObject({outfit,wear:{[coat]:{fit:'half off her shoulders'}}});
});

it.each([1,3])('checks an unillustrated change after the last marker with at most one extra call, batch size %i',async size=>{
  useComicChannel();settings.autoTag.streamAnalysisBatchSize=size;
  const coat='red wool coat with brass buttons', panel='This is the main panel.';
  const text='小雪穿红外套走到门口。\n[img: 小雪站在门口]\n\n小雪解开外套扣子。';
  beginStreamSession('A');feedStreamText(text);await flush();
  expect(h.analyses).toHaveLength(size===1?1:0);
  finishStreamInput();await attachStory(text);
  const task=h.analyses[0];
  const tail={complete:true,facts:'小雪在门口解扣',changes:{小雪:{wear:{[wardrobeId(coat)]:{fit:'unbuttoned'}}}}};
  if(size===3)expect(task.m[0].note).toContain('小雪解开外套扣子。');
  else expect(task.m[0].note).not.toContain('小雪解开外套扣子。');
  task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
    tag:panel+' Full body.',characters:[{name:'小雪',panel,tag:'girl, full body',wardrobe:coat}],
    visualState:{complete:true,facts:'小雪站在门口',changes:{}},
  })],...(size===3?{visualState:tail}:{})}));task.resolve();await flush();await flush();
  expect(h.analyses).toHaveLength(size===1?2:1);
  expect(h.images).toHaveLength(1);
  expect(h.images[0].input.characters[0].tag).toContain(coat);
  expect(h.images[0].input.characters[0].tag).not.toContain('unbuttoned');
  if(size===1){
    const follow=h.analyses[1];
    expect(follow.o.source).toContain('末段穿搭状态');
    expect(follow.m.at(-1).content).toContain('小雪解开外套扣子。');
    expect(follow.m.at(-1).content).toContain(wardrobeId(coat));
    expect(follow.m.reduce((total:number,message:{content:string})=>total+message.content.length,0)).toBeLessThan(800);
    follow.o.validate(JSON.stringify({images:[],changes:[],visualState:tail}));follow.resolve();await flush();await flush();
  }
  expect(readVisualArchive(h.ctx.chat,2,[]).changes.小雪).toMatchObject({outfit:coat,wear:{[coat]:{fit:'unbuttoned'}}});
});

it('does not send a wardrobe request for a non-story footer after the last marker',async()=>{
  useComicChannel();settings.autoTag.streamAnalysisBatchSize=1;
  const text='小雪在门口放下书。\n[img: 小雪放下书]\n\n<summary>本轮总结：下轮可能有换装。</summary>';
  beginStreamSession('A');feedStreamText(text);await flush();await attachStory(text);
  const task=h.analyses[0];
  task.o.validate(JSON.stringify({images:[nativePage('M1')],changes:[]}));task.resolve();await flush();await flush();
  expect(h.analyses).toHaveLength(1);
  expect(h.images).toHaveLength(1);
});

it('checks only new text when an illustrated floor continues without another image marker',async()=>{
  useComicChannel();
  const coat='red wool coat with brass buttons';
  const slot=serializeImageTag({slotId:'previous',tag:'station',nl:'',negative:'',characters:[],size:'portrait'});
  const earlier='小雪穿红外套来到车站。';
  h.ctx.chat.push(ai(earlier+'\n'+slot));
  const previous=h.ctx.chat[1];
  await saveVisualArchive(1,'A',previous,null,[],readVisualArchive(h.ctx.chat,1,[]).basis,[],{小雪:{outfit:coat}});
  beginStreamSession('A','continue');
  previous.mes+='\n\n小雪把外套脱下。';
  expect(await reconcileStreamFloor(1,'A')).toBe(true);await flush();await flush();
  expect(h.analyses).toHaveLength(1);
  const task=h.analyses[0];
  expect(task.o.source).toContain('末段穿搭状态');
  task.o.validate(JSON.stringify({images:[],changes:[],visualState:{complete:true,facts:'小雪脱下外套',changes:{小雪:{wear:{coat:{off:true}}}}}}));
  task.resolve();await flush();await flush();
  expect(readVisualArchive(h.ctx.chat,2,[]).changes.小雪).toMatchObject({outfit:coat,wear:{[coat]:{off:true}}});
  expect(h.images).toHaveLength(0);
  expect(parseImageTags(h.ctx.chat[1].mes)).toEqual([slot]);
});

describe('fast visual archive integrated with native comic plans',()=>{
 it('reconciles a late-arriving wardrobe before sending and saving the next page wear',async()=>{
  useComicChannel();
  Object.assign(settings.autoTag,{streamAnalysisBatchSize:1,streamAnalysisConcurrency:2});
  const text='小雪穿上带黄铜扣的红色羊毛外套，走进门厅。\n[img: 刚进门]\n她脱下外套，搭在椅背上。\n[img: 脱去外套]';
  const coat='red wool coat with brass buttons', shirt='white turtleneck', outfit=coat+', '+shirt;
  beginStreamSession('A');feedStreamText(text);await flush();await attachStory(text);
  const panel='This is the main panel.';
  function deliver(index:number,fields:object){
    const task=h.analyses[index];
    task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
      tag:panel+' Full body.',characters:[{name:'小雪',panel,tag:'girl, full body',...fields}],
    })]}));task.resolve();
  }
  deliver(1,{wear:{[wardrobeId(coat)]:{off:true}}});await flush();
  expect(h.images).toHaveLength(0);
  deliver(0,{wardrobe:outfit});await flush();await flush();
  expect(h.analyses).toHaveLength(2);
  expect(h.images).toHaveLength(2);
  expect(h.images[0].input.characters[0].tag).toContain(outfit);
  expect(h.images[1].input.characters[0].tag).toContain(shirt);
  expect(h.images[1].input.characters[0].tag).not.toContain(coat);
  const archive=readVisualArchive(h.ctx.chat,2,[]);
  expect(archive.changes.小雪).toMatchObject({outfit,wear:{[coat]:{off:true}}});
 });

 it('does not let a later legacy shorthand seed the wardrobe ahead of an earlier full record',async()=>{
  useComicChannel();
  settings.autoTag.streamAnalysisBatchSize=1;
  settings.autoTag.streamAnalysisConcurrency=2;
  const text='小雪在门口穿好白色高领长袖上衣和黑色平底鞋。\n[img: 门口全身]\n她走到窗边，没有换装。\n[img: 窗边全身]';
  beginStreamSession('A');feedStreamText(text);await flush();await attachStory(text);
  const panel='This is the main panel.', wardrobe='white matte turtleneck, long sleeves, black flats';
  const deliver=(i:number,clothes:object)=>{
    h.analyses[i].o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
      tag:panel+' Full body.',characters:[{name:'小雪',panel,tag:'girl, full body',...clothes}],
    })]}));
    h.analyses[i].resolve();
  };
  deliver(1,{outfit:'white tight top'});await flush();
  expect(h.images).toHaveLength(0);
  deliver(0,{wardrobe});await flush();
  expect(h.images).toHaveLength(2);
  for(const image of h.images)expect(image.input.characters[0].tag).toContain(wardrobe);
  expect(readVisualArchive(h.ctx.chat,2,[]).changes.小雪?.outfit).toBe(wardrobe);
 });

 it.each([true,false])('uses the newly created TT floor when generation starts before the user message, host processor=%s',async hasProcessor=>{
  useComicChannel();settings.autoTag.streamAnalysisBatchSize=1;
  h.ctx.chat.push(ai('上一轮她还穿着蓝外套。'));
  beginStreamSession('A');
  h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'换件衣服',send_date:'next-user'});
  const text='她换上黄雨衣，走到门口。\n[img: 女主在门口]';
  h.ctx.chat.push({...ai(text),send_date:'next-ai'});
  if(hasProcessor)h.ctx.streamingProcessor={messageId:3,isFinished:false};
  feedStreamText(text);await flush();
  const task=h.analyses[0];
  expect(task.m[0].targetFloor).toBe(3);
  task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{
   visualState:{complete:true,facts:'她站在门口',changes:{小雪:{outfit:'yellow raincoat'}}},
  })]}));task.resolve();await flush();
  await reconcileStreamFloor(3,'A');await flush();
  const archive=readVisualArchive(h.ctx.chat,4,[]);
  expect(archive.changes.小雪.outfit).toBe('yellow raincoat');
  expect(h.ctx.chat[1].extra.bbiVisualArchive).toBeUndefined();
  expect(h.analyses).toHaveLength(1);
 });

 it('saves a later explicit outfit without visualState before NAI, while retaining the unconfirmed prose',async()=>{
  useComicChannel();
  const body='小雪从站台走来。\n[img: 小雪走来]\n小雪换上黄雨衣，站在门口。\n[img: 小雪在门口]\n她低头微笑。\n[img: 小雪面部特写]';
  beginStreamSession('A');feedStreamText(body);await flush();await attachStory(body);
  const task=h.analyses[0],panel='This is the main panel.';
  task.o.validate(JSON.stringify({changes:[],images:[
   nativePage('M1'),
   nativePage('M2',{tag:panel+' Full body, standing at the door.',characters:[{name:'小雪',panel,tag:'girl, standing',outfit:'yellow raincoat'}]}),
   nativePage('M3',{tag:panel+' Close-up on her face.',characters:[{name:'小雪',panel,tag:'girl, smiling',outfit:'gold hair clip'}]}),
  ]}));task.resolve();await flush();
  expect(saveImageResult).not.toHaveBeenCalled();
  const archive=readVisualArchive(h.ctx.chat,2,[]);
  expect(archive.changes.小雪.outfit).toBe('yellow raincoat');
  expect(archive.pending).toContain('小雪从站台走来。');
  expect(archive.pending).toContain('小雪换上黄雨衣，站在门口。');
 });

 it('carries the previous visual archive before NAI and leaves historical prose to the configured window',async()=>{
  useComicChannel();
  settings.autoTag.contextMessages=30;
  settings.autoTag.streamAnalysisBatchSize=1;
  settings.nai.comicReasoningByModel={'["compact","openai","https://api.deepseek.com/v1","deepseek-flash"]':'off'};
  const first='小雪换黄雨衣、扎马尾、化淡妆。\n[img: 女主出门]\n她在门口收起银发夹。';
  beginStreamSession('A');feedStreamText(first);await flush();await attachStory(first);
  const task=h.analyses[0];
  expect(task.o.reasoningOverride).toBeUndefined();
  task.o.validate(JSON.stringify({changes:[snowProfile()],images:[nativePage('M1',{
    visualState:{complete:true,facts:'小雪来到门口',changes:{小雪:{outfit:'yellow raincoat',hair:'ponytail',makeup:'light makeup'}}},
  })]}));task.resolve();await flush();
  expect(saveImageResult).not.toHaveBeenCalled();
  const archive=readVisualArchive(h.ctx.chat,2,[]);
  expect(archive.changes).toEqual({小雪:{hair:'ponytail',makeup:'light makeup',outfit:'yellow raincoat'}});
  expect(archive.pending).toBe('她在门口收起银发夹。');
  const tail=h.analyses.find(item=>item.o.source?.includes('末段穿搭状态'));
  tail.o.validate(JSON.stringify({images:[],changes:[],visualState:{complete:true,facts:'没有穿搭变化',changes:{}}}));
  tail.resolve();await flush();
  beginStreamSession('A');
  h.ctx.chat.push(ai('这一楼只写别人在月台等车。'));
  expect(await reconcileStreamFloor(2,'A')).toBe(false);
  h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续',send_date:'user2'});
  beginStreamSession('A');feedStreamText('小雪走到月台。\n[img: 女主在月台]');await flush();
  const request=h.analyses.find(item=>item.m[0]?.note?.includes('女主在月台')).m[0];
  expect(request.note).toContain('yellow raincoat');
  expect(request.note).toContain('ponytail');
  expect(request.note).not.toContain('她在门口收起银发夹。');
  expect(request.note).not.toContain('这一楼只写别人在月台等车。');
  expect(request.options.contextMessages).toBe(30);
  expect(request.note).not.toContain('小雪换黄雨衣、扎马尾、化淡妆。');
 });
 it('reuses the confirmed look when continuing the same AI floor and records the new look after it',async()=>{
  useComicChannel();
  settings.autoTag.streamAnalysisBatchSize=1;
  const original='小雪披上黄雨衣。\n[img: 小雪出门]';
  beginStreamSession('A');feedStreamText(original);await flush();await attachStory(original);
  const answer=(outfit:string)=>JSON.stringify({changes:[],images:[nativePage('M1',{
   visualState:{complete:true,facts:'人物来到车站',changes:{小雪:{outfit}}},
  })]});
  h.analyses[0].o.validate(answer('yellow raincoat'));h.analyses[0].resolve();await flush();
  expect(readVisualArchive(h.ctx.chat,2,[]).changes.小雪.outfit).toBe('yellow raincoat');
  const continued='小雪换上灰色外套。\n[img: 小雪换衣]';
  beginStreamSession('A','continue');feedStreamText(continued);await flush();
  expect(h.analyses[1].m[0].note).toContain('yellow raincoat');
  h.ctx.chat[1].mes+='\n'+continued;
  await reconcileStreamFloor(1,'A');await flush();
  h.analyses[1].o.validate(answer('gray jacket'));h.analyses[1].resolve();await flush();
  const archive=readVisualArchive(h.ctx.chat,2,[]);
  expect(archive.changes.小雪.outfit).toBe('gray jacket');
  expect(archive.pending).toBe('');
 });
 it('keeps an explicit uncommon garment through dispatch and carries it across incomplete-summary batches',async()=>{
  useComicChannel();const text=Array.from({length:6},(_,i)=>'小雪事件'+i+'发生。\n[img: 画面'+i+']').join('\n');
  beginStreamSession('A');feedStreamText(text);await flush();
  const response=(first:boolean)=>JSON.stringify({changes:first?[snowProfile({hair:'silver hair',outfit:'red coat'})]:[],images:['M1','M2','M3'].map((id,i)=>nativePage(id,{
    characters:[{name:'小雪',tag:'girl, walking, full body',...(first&&!i?{outfit:'yellow poncho'}:{})}],
    visualState:{complete:false},
  }))});
  h.analyses[0].o.validate(response(true));h.analyses[0].resolve();await flush();
  expect(h.analyses).toHaveLength(2);
  h.analyses[1].o.validate(response(false));h.analyses[1].resolve();await flush();
  expect(h.images).toHaveLength(6);
  for(const image of h.images){expect(image.input.characters[0].tag).toContain('yellow poncho');expect(image.input.characters[0].tag).not.toContain('red coat');}
 });
 it.each(['standard','simple','fast'] as const)('ignores saved legacy fast-mode overrides in %s',async(mode)=>{
  useComicChannel();settings.nai.comicAnalysisMode=mode;
  const {comicReasoningKey}=await import('@/api/comicReasoning');
  settings.nai.comicReasoningByModel={[comicReasoningKey(settings.channels[0])]:'off'};
  beginStreamSession('A');feedStreamText(story(3));await flush();
  const task=h.analyses[0];expect(task.m[0].analysisMode).toBe(mode);
  expect(task.o).not.toHaveProperty('onContent');expect(task.o).not.toHaveProperty('reasoningOverride');expect(task.o).not.toHaveProperty('stream');
  finishAnalysis(0);await flush();expect(h.images).toHaveLength(3);
 });
 it('captures fast mode for the running floor and switches back to simple on the next floor',async()=>{
  useComicChannel();beginStreamSession('A');settings.nai.comicAnalysisMode='simple';feedStreamText(story(3));await flush();
  expect(h.analyses[0].m[0].analysisMode).toBe('fast');expect(h.analyses[0].o).not.toHaveProperty('onContent');
  finishAnalysis(0);await flush();await attachStory(story(3));h.ctx.chat.push({name:'User',is_user:true,is_system:false,mes:'继续'});
  beginStreamSession('A');feedStreamText(story(3));await flush();expect(h.analyses[1].m[0].analysisMode).toBe('simple');
  expect(h.analyses[1].o).not.toHaveProperty('onContent');
 });
 it('reuses a confirmed prefix only for the next batch and leaves unprocessed narrative intact',async()=>{
  useComicChannel();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.validate(JSON.stringify({changes:[],images:['M1','M2','M3'].map((id,i)=>nativePage(id,{visualState:{complete:true,facts:'已确认的先前事实'+i,changes:{}}}))}));task.resolve();await flush();
  feedStreamText(story(6));await flush();const note=h.analyses[1].m[0].note;
  expect(note).toContain('已确认的前情');expect(note).toContain('已确认的先前事实2');expect(note).not.toContain('事件0发生');
 });
});

describe('native comic reasoning and progressive dispatch',()=>{
 function nativeMode(mode:'standard'|'simple'|'fast'='standard',progressive=true){
  useComicChannel();settings.nai.comicAnalysisMode=mode;Object.assign(settings.autoTag,{streamProgressivePages:progressive,maxImages:3});
 }
 it.each([true,false])('sends the same panel and character prompts in standard and fast with progressive=%s',async progressive=>{
  const images=['M1','M2','M3'].map(id=>nativePage(id,{
   tag:'SFW, 2girls, comic, 2 panels, station, medium shot',
   characters:[{name:'小雪',tag:'girl, source#hug, standing behind her',outfit:'white jacket'},{name:'同伴',tag:'girl, target#hug, facing forward',outfit:'blue coat'}],
  }));
  const result=[];
  for(const mode of ['standard','fast'] as const){
   const before=h.images.length;
   nativeMode(mode,progressive);beginStreamSession('A');feedStreamText(story(3));await flush();
   const task=h.analyses.at(-1)!;
   expect(Boolean(task.o.onContent)).toBe(progressive);
   const response=JSON.stringify({changes:[],images:mode==='standard'?images:images.map(image=>({...image,
    visualState:{complete:true,facts:'两人在站台相遇',changes:{}},
   }))});
   task.o.onContent?.(response);task.o.validate(response);task.resolve();await flush();
   expect(h.images).toHaveLength(before+3);
   result.push(h.images.slice(before).map(({input})=>({prompt:input.prompt,characters:input.characters,size:input.size})));
   stopCurrentStream();
  }
  expect(result[0]).toHaveLength(3);
  expect(result[1]).toEqual(result[0]);
 });
 it.each(['standard','simple','fast'] as const)('applies a %s request override without changing its native protocol or stored channel',async(mode)=>{
  nativeMode(mode,false);const {comicReasoningKey}=await import('@/api/comicReasoning');
  const before=JSON.stringify(settings.channels[0]);settings.nai.comicReasoningByModel={[comicReasoningKey(settings.channels[0],mode==='simple'?'simple':'standard')]:'off'};
  beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  expect(task.o.reasoningOverride).toEqual({thinking:{type:'disabled'}});
  expect(task.o).not.toHaveProperty('onContent');expect(JSON.stringify(settings.channels[0])).toBe(before);
  finishAnalysis(0);await flush();expect(h.images).toHaveLength(3);
 });
 it.each(['standard','simple','fast'] as const)('dispatches a complete %s page before EOF and never generates it twice',async(mode)=>{
  nativeMode(mode);beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  expect(task.o.stream).toBe(true);expect(task.m[0].note).toContain('先完整输出changes');expect(task.m[0].note).not.toContain('输出顺序不限');
  task.o.onContent('{"changes":[],"images":['+JSON.stringify(nativePage('M1'))+',');await flush();expect(h.images).toHaveLength(1);
  task.o.validate(JSON.stringify({changes:[],images:['M1','M2','M3'].map(id=>nativePage(id))}));task.resolve();await flush();
  expect(h.images).toHaveLength(3);expect(h.analyses).toHaveLength(1);
 });
 it('does not dispatch images-first replies or drafts before the full valid plan arrives',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.onContent('<thinking>{"changes":[],"images":['+JSON.stringify(nativePage('M1')));await flush();expect(h.images).toHaveLength(0);
  const raw=JSON.stringify({images:['M1','M2','M3'].map(id=>nativePage(id)),changes:[]});
  task.o.onContent(raw);await flush();expect(h.images).toHaveLength(0);task.o.validate(raw);task.resolve();await flush();expect(h.images).toHaveLength(3);
 });
 it('waits for complete shared changes and never dispatches an unfinished first page',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.onContent('{"changes":[{"name":"小雪"');await flush();expect(h.images).toHaveLength(0);
  const prefix='{"changes":[],"images":[';
  task.o.onContent(prefix+'{"position":"M1","tag":"unfinished');await flush();expect(h.images).toHaveLength(0);
  task.o.onContent(prefix+JSON.stringify(nativePage('M1'))+',');await flush();expect(h.images).toHaveLength(1);
  task.o.validate(JSON.stringify({changes:[],images:['M1','M2','M3'].map(id=>nativePage(id))}));task.resolve();await flush();expect(h.images).toHaveLength(3);expect(h.analyses).toHaveLength(1);
 });
 it('keeps every accepted native page after a late transport failure without another analysis',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.onContent(JSON.stringify({changes:[],images:['M1','M2','M3'].map(id=>nativePage(id))}));await flush();expect(h.images).toHaveLength(3);
  task.reject(Error('connection closed after final page'));await flush();expect(h.images).toHaveLength(3);expect(h.analyses).toHaveLength(1);
 });
 it('validates source ownership and carries a full main outfit past a later crop',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  const actor=(extra:any={})=>({name:'小雪',tag:'girl, full body',nl:'',...extra});
  const pages=[nativePage('M1',{characters:[actor({outfit:'white jacket, blue trousers, black boots'}),actor({tag:'girl, face close-up',outfit:'blue hat'})]}),nativePage('M2',{characters:[actor()]}),nativePage('M3')];
  task.o.onContent('{"changes":[],"images":['+JSON.stringify(pages[0])+',');await flush();
  task.o.validate(JSON.stringify({changes:[],images:pages}));task.resolve();await flush();
  expect(h.images[1].input.characters[0].tag).toContain('white jacket, blue trousers, black boots');
  expect(h.images[1].input.characters[0].tag).not.toContain('blue hat');expect(h.images).toHaveLength(3);
 });
 it('preserves an accepted page and retries only unfinished pages after transport failure',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.onContent('{"changes":[],"images":['+JSON.stringify(nativePage('M1'))+',');await flush();
  task.reject(Error('network ended'));await flush();expect(h.analyses).toHaveLength(2);expect(h.analyses[1].m[0].options.maxImages).toBe(1);
  finishAnalysis(1);await flush();finishAnalysis(2);await flush();expect(h.images).toHaveLength(3);
  expect(h.images.filter(image=>image.input.prompt==='SFW, 1girl, comic, 1 panel')).toHaveLength(1);
 });
 it('does not silently replace a page or its change prefix after rendering has started',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  task.o.onContent('{"changes":[],"images":['+JSON.stringify(nativePage('M1'))+',');await flush();
  expect(()=>task.o.validate(JSON.stringify({changes:[],images:[nativePage('M1',{tag:'different scene'}),nativePage('M2'),nativePage('M3')]}))).toThrow('修改');
  task.reject(Error('modified accepted page'));await flush();expect(h.images).toHaveLength(1);expect(h.analyses).toHaveLength(2);
 });
 it('stops late page dispatch after the chat owner changes',async()=>{
  nativeMode();beginStreamSession('A');feedStreamText(story(3));await flush();const task=h.analyses[0];
  h.ctx.getCurrentChatId=()=> 'B';task.o.onContent('{"changes":[],"images":['+JSON.stringify(nativePage('M1'))+',');await flush();expect(h.images).toHaveLength(0);
 });
});
