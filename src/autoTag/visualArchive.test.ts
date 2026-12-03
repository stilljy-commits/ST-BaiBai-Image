import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseVisualState, readVisualArchive, resolveVisualValue, saveVisualArchive, visualLockNote, visualPoint, visualStory, VISUAL_EXTRA } from './visualArchive';
import type { STMessage } from '@/st/context';

const story = (mes: string): STMessage => ({ name: 'AI', is_user: false, is_system: false, mes });
function saved(chat: STMessage[], floor: number, prefix: string, changes = {}) {
  const message = chat[floor];
  const basis = readVisualArchive(chat, floor, []).basis;
  message.extra = { [VISUAL_EXTRA]: { v: 1, branches: {
    [message.swipe_id ?? 0]: { basis, points: [visualPoint(visualStory(prefix, []), changes, '场景在车站')] },
  } } };
}

afterEach(() => vi.unstubAllGlobals());

describe('current look across AI floors', () => {
  it('opens with the current value or the fixed fallback, including an explicit empty outfit', () => {
    const fixed = { outfit: 'blue coat', hair: 'black hair' };
    expect(resolveVisualValue('hair', { hair: 'ponytail' }, fixed)).toBe('ponytail');
    expect(resolveVisualValue('hair', { hair: null }, fixed)).toBe('black hair');
    expect(resolveVisualValue('hair', {}, fixed)).toBe('black hair');
    expect(resolveVisualValue('outfit', { outfit: '' }, fixed)).toBe('');
    expect(resolveVisualValue('makeup', {}, fixed)).toBe('');
  });

  it('trusts a visual summary only when the model confirmed coverage and used valid fields', () => {
    const changes = { 小满: { outfit: '', hair: 'ponytail', makeup: null } };
    expect(parseVisualState({ complete: true, facts: ' 站台等车 ', changes })).toEqual({ facts: '站台等车', changes });
    expect(parseVisualState({ complete: false, facts: '站台等车', changes })).toEqual({ facts: '', changes, complete: false });
    expect(parseVisualState({ complete: true, facts: '站台等车', changes: { 小满: { outfit: [] } } })).toBeUndefined();
  });

  it('reads known clothes from a partial point while preserving all unchecked prose', () => {
    const chat = [story('小满在站台。\n小满换上黄雨衣。')];
    const basis = readVisualArchive(chat, 0, []).basis;
    chat[0].extra = { [VISUAL_EXTRA]: { v: 1, branches: {
      0: { basis, points: [visualPoint(visualStory(chat[0].mes, []), { 小满: { outfit: 'yellow raincoat' } }, '', false)] },
    } } };
    const archive = readVisualArchive(chat, 1, []);
    expect(archive.changes.小满.outfit).toBe('yellow raincoat');
    expect(archive.pending).toBe('小满在站台。\n\n小满换上黄雨衣。');
  });

  it('retains an outfit and a temporary look after an absent chapter; preserves subsequent unprocessed prose', () => {
    const first = '小满换了黄雨衣，扎好马尾。';
    const chat = [story(first + '\n<bbi_image><pending>出门</pending></bbi_image>\n她放下钥匙。'), story('齐远独自在站台等车。')];
    saved(chat, 0, first, { 小满: { outfit: 'yellow raincoat', hair: 'ponytail' } });
    const state = readVisualArchive(chat, 2, []);
    expect(state.changes).toEqual({ 小满: { outfit: 'yellow raincoat', hair: 'ponytail' } });
    expect(state.pending).toBe('她放下钥匙。\n\n齐远独自在站台等车。');
    expect(state.pending).not.toContain(first);
  });

  it('merges by field, clears a temporary value, and honors older picture positions', () => {
    const chat = [story('她扎上马尾，涂口红。'), story('她换上灰外套。\n她擦掉口红。')];
    saved(chat, 0, chat[0].mes, { 小满: { hair: 'ponytail', makeup: 'red lipstick' } });
    saved(chat, 1, chat[1].mes, { 小满: { outfit: 'gray jacket', makeup: null } });
    expect(readVisualArchive(chat, 1, [], '她换上灰外套。'.length).changes.小满).toEqual({ hair: 'ponytail', makeup: 'red lipstick' });
    expect(readVisualArchive(chat, 2, []).changes.小满).toEqual({ hair: 'ponytail', outfit: 'gray jacket', makeup: null });
  });

  it('keeps pinned clothes through automatic changes, then accepts a new outfit after unlock', () => {
    const chat = ['她穿着黄外套。', '她换上蓝衣，把头发扎起来。', '用户解锁。', '她换上灰衣。'].map(story);
    const pinned = 'yellow coat';
    for (const [floor, changes] of [
      { 小满: { outfit: pinned } }, { 小满: { outfit: 'blue coat', hair: 'ponytail' }, 同伴: { outfit: 'blue coat' } },
      {}, { 小满: { outfit: 'gray coat' } },
    ].entries()) saved(chat, floor, chat[floor].mes, changes);
    for (const [floor, lock] of [[0, pinned], [2, null]] as const) {
      const branch = (chat[floor].extra as any)[VISUAL_EXTRA].branches[0];
      branch.manual = { ...branch.points[0], changes: { 小满: { outfit: pinned } }, outfitLocks: { 小满: lock } };
    }
    expect(readVisualArchive(chat, 2, [])).toMatchObject({
      changes: { 小满: { outfit: pinned, hair: 'ponytail' }, 同伴: { outfit: 'blue coat' } }, outfitLocks: { 小满: pinned },
    });
    expect(readVisualArchive(chat, 2, [], undefined, { includeLocks: false }).changes.小满.outfit).toBe('blue coat');
    expect(readVisualArchive(chat, 3, []).changes.小满.outfit).toBe(pinned);
    expect(readVisualArchive(chat, 4, []).changes.小满.outfit).toBe('gray coat');
    expect(readVisualArchive(chat, 4, []).outfitLocks).toEqual({});
    chat[0].swipes = [chat[0].mes, '另一段正文。'];
    chat[0].swipe_id = 1;
    chat[0].mes = chat[0].swipes[1];
    expect(readVisualArchive(chat, 1, []).outfitLocks).toEqual({});
  });

  it('blocks only locked fields until their individual unlock, while reading old clothes locks', () => {
    const chat = ['她进门。','她换一件夹克。','用户只解锁头发。','她换了发型和眼睛颜色。'].map(story);
    for (const [floor, changes] of [
      {小满:{hair:'long black hair',eyes:'amber eyes',outfit:'blue coat'}},
      {小满:{hair:'short blonde hair',eyes:'green eyes',outfit:'red jacket',makeup:'soft makeup'}},
      {},
      {小满:{hair:'curly red hair',eyes:'blue eyes'}},
    ].entries()) saved(chat,floor,chat[floor].mes,changes);
    const first=(chat[0].extra as any)[VISUAL_EXTRA].branches[0];
    first.manual={...first.points[0],changes:{},appearanceLocks:{小满:{hair:'long black hair',eyes:'amber eyes'}}};
    const unlock=(chat[2].extra as any)[VISUAL_EXTRA].branches[0];
    unlock.manual={...unlock.points[0],changes:{},appearanceLocks:{小满:{hair:null}}};
    expect(readVisualArchive(chat,2,[])).toMatchObject({
      changes:{小满:{hair:'long black hair',eyes:'amber eyes',outfit:'red jacket',makeup:'soft makeup'}},
      appearanceLocks:{小满:{hair:'long black hair',eyes:'amber eyes'}},
    });
    expect(readVisualArchive(chat,4,[])).toMatchObject({
      changes:{小满:{hair:'curly red hair',eyes:'amber eyes'}},
      appearanceLocks:{小满:{eyes:'amber eyes'}},
    });
    expect(visualLockNote({},{})).toBe('');
    const note=visualLockNote({},readVisualArchive(chat,4,[]).appearanceLocks);
    expect(note).toContain('"小满":{"eyes":"amber eyes"}');
    expect(note).not.toContain('hair');
  });

  it('rejects later summaries that depended on an edited or switched version', () => {
    const chat = [story('她换成黄外套。'), story('她走进站台。')];
    chat[0].swipes = [chat[0].mes, '她换成绿外套。'];
    saved(chat, 0, chat[0].mes, { 小满: { outfit: 'yellow coat' } });
    saved(chat, 1, chat[1].mes, { 小满: { makeup: 'silver eyeshadow' } });
    chat[0].swipe_id = 1;
    chat[0].mes = '她换成绿外套。';
    const archive = readVisualArchive(chat, 2, []);
    expect(archive.changes).toEqual({});
    expect(archive.pending).toBe('她换成绿外套。\n\n她走进站台。');
  });

  it('keeps only the latest user choice per field when a chat is reopened and the old locks still exist', async () => {
    const name = '小满';
    const chat = [story('她穿黑裤走过车站。'), story('她在椅子旁停下。')];
    saved(chat, 0, chat[0].mes, { [name]: { outfit: 'black trousers' } });
    const old = (chat[0].extra as any)[VISUAL_EXTRA].branches[0];
    old.manual = { ...old.points[0], changes: {}, outfitLocks: { [name]: 'black trousers' },
      appearanceLocks: { [name]: { hair: 'black hair', eyes: 'blue eyes' } } };
    let disk: Record<string, unknown> = {};
    const ctx = { chat, chatMetadata: {}, getCurrentChatId: () => 'A',
      saveChat: async () => { disk = structuredClone(ctx.chatMetadata); } };
    vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
    vi.stubGlobal('document', { querySelector: () => null });
    const basis = readVisualArchive(chat, 1, []).basis;
    const pin = { caption: 'blue linen trousers rolled at the cuffs', configuration: 'blue linen trousers',
      wear: { 'blue linen trousers': { fit: 'rolled at the cuffs' } } };
    expect(await saveVisualArchive(1, 'A', chat[1], null, [], basis, [], undefined, { [name]: pin }, { [name]: { hair: 'brown hair' } })).toBe(true);
    ctx.chat = structuredClone(chat);
    ctx.chatMetadata = disk;
    ctx.chat[1].mes = '她沿着街道向前走。';
    delete ctx.chat[1].extra;
    expect(readVisualArchive(ctx.chat, 2, [])).toMatchObject({
      outfitLocks: { [name]: pin.configuration }, appearanceLocks: { [name]: { hair: 'brown hair', eyes: 'blue eyes' } },
      changes: { [name]: { outfit: pin.configuration, wear: pin.wear, hair: 'brown hair' } },
    });
    expect(readVisualArchive(ctx.chat, 2, [], undefined, { includeLocks: false }).outfitLocks).toEqual({});
    expect(await saveVisualArchive(1, 'A', ctx.chat[1], null, [], basis, [], { [name]: { outfit: pin.configuration, wear: pin.wear } },
      { [name]: null }, { [name]: { hair: null } })).toBe(true);
    expect(readVisualArchive(ctx.chat, 2, [])).toMatchObject({
      outfitLocks: {}, appearanceLocks: { [name]: { eyes: 'blue eyes' } }, changes: { [name]: { outfit: pin.configuration } },
    });
    expect(readVisualArchive(ctx.chat, 2, []).appearanceLocks[name].hair).toBeUndefined();
    expect(readVisualArchive([story('另一个聊天。')], 1, []).outfitLocks).toEqual({});
    expect(Object.keys(readVisualArchive(ctx.chat, 2, []).outfitLocks)).toEqual([]);
  });
});
