import { describe, expect, it } from 'vitest';
import { applyComicAppearanceLocks } from './appearanceLocks';

const name='小雪';
describe('field-specific appearance locks',()=>{
  it('supports all six appearance fields without removing pose, clothing, or weight on unrelated tags',()=>{
    const person={name,nl:'',tag:'girl, short blonde hair, 1.2::brown eyes, gentle smile::, tan skin, tall, sunglasses, red lipstick, rubber boots, waving',
      negative:'amber eyes, shaky lines, short blonde hair'};
    const result=applyComicAppearanceLocks(person,{[name]:{
      hair:'long black hair',eyes:'amber eyes',skin:'pale skin',body:'petite',
      extra:'frameless glasses',makeup:'peach lip tint',
    }});
    expect(result.tag).toBe('girl, 1.2::gentle smile::, rubber boots, waving, long black hair, amber eyes, pale skin, petite, frameless glasses, peach lip tint');
    expect(result.negative).toBe('shaky lines');
  });
  it('preserves unrelated adornments and expressions and skips cropped or closed eyes',()=>{
    const locks={[name]:{eyes:'blue eyes',hair:'long black hair',extra:'frameless glasses',body:'athletic build'}};
    const full=applyComicAppearanceLocks({name,nl:'',tag:'girl, green eyes, closed eyes, hair clip, red bangs, sunglasses'},locks);
    expect(full.tag).toBe('girl, closed eyes, hair clip, long black hair, frameless glasses, athletic build');
    const cropped=applyComicAppearanceLocks({name,nl:'',framing:'Close-up of her hands',tag:'girl, holding a ticket'},locks);
    expect(cropped.tag).toBe('girl, holding a ticket');
  });
  it('reconstructs the same prompt when the model skips the locked attributes in all four panels',()=>{
    const locks={[name]:{hair:'long black hair',eyes:'amber eyes',extra:'frameless glasses'}};
    const actions=['opening a map','pointing at a station','walking to a bench','waving'];
    const modelText=(compact:boolean)=>actions.map((action,index)=>({name,nl:'',panel:'Panel '+(index+1),
      tag:'girl, '+action+(compact?'':', long black hair, amber eyes, frameless glasses')}));
    const original=modelText(false),compact=modelText(true);
    expect(compact.map(character=>applyComicAppearanceLocks(character,locks))).toEqual(original.map(character=>applyComicAppearanceLocks(character,locks)));
    expect(JSON.stringify(original).length-JSON.stringify(compact).length).toBe(192);
  });
  it('keeps eyewear gestures while removing conflicting eyewear styles',()=>{
    const locks={[name]:{extra:'frameless glasses'}};
    const full=applyComicAppearanceLocks({name,nl:'',tag:'girl, round glasses, pointing at the map, left hand adjusting her red-framed sunglasses',negative:'adjusting dark glasses, low quality'},locks);
    expect(full.tag).toBe('girl, pointing at the map, left hand adjusting her glasses, frameless glasses');
    expect(full.negative).toBe('low quality');
    const reproduced=applyComicAppearanceLocks({name,nl:'',tag:'girl, left hand pushing up the bridge of her glasses'},locks);
    expect(reproduced.tag).toBe('girl, left hand pushing up the bridge of her glasses, frameless glasses');
  });
  it('keeps locked details outside finger and rear-view crops and respects hidden hair',()=>{
    const locks={[name]:{eyes:'amber eyes',hair:'long black braid',extra:'frameless glasses'}};
    const finger=applyComicAppearanceLocks({name,nl:'',framing:'Extreme close-up on a finger',tag:'girl, touching a station symbol'},locks);
    expect(finger.tag).toBe('girl, touching a station symbol');
    const rear=applyComicAppearanceLocks({name,nl:'',tag:'girl, medium shot from behind, waving, green eyes, round glasses'},locks);
    expect(rear.tag).toBe('girl, medium shot from behind, waving, long black braid');
    const hood=applyComicAppearanceLocks({name,nl:'',tag:'girl, hood covering her hair, smiling, red hair'},locks);
    expect(hood.tag).toBe('girl, hood covering her hair, smiling, amber eyes, frameless glasses');
  });
});
