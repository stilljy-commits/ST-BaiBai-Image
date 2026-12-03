import { describe, expect, it } from 'vitest';
import { buildAutoTagMessages, captureAutoTagEnvironment } from './prompt';
import { prepareStreamBatch } from './streamBatch';
import { settings } from '@/state/settings';
import { normalizeComicRuleTabs, selectComicRuleTab, updateComicRuleText } from '@/state/comicRuleTabs';
import type { STContext } from '@/st/context';
import { COMIC_VISUAL_RULES } from '@/comic/rules';

const prose = '成年旅客小雪在车站查看地图，然后向同伴挥手。';
const ctx = { chat: [{ name: 'Char', is_user: false, is_system: false, mes: prose }], name1: 'User', name2: 'Char', chatMetadata: {} } as unknown as STContext;
const batch = prepareStreamBatch([{ id: 'first', input: { text: prose, intent: '查看地图', raw: '', prefix: '', sourceLine: 0 } }], [], true);

describe('shared visual rules and active natural-language rules across analysis modes', () => {
  it.each(['standard', 'simple', 'fast'] as const)('uses the shared defaults and only the selected rule group in %s', async mode => {
      const profile = { naiCharPrompts: true, nl: false, lockedSize: 'portrait' as const };
      const environment = captureAutoTagEnvironment(profile);
      environment.backend = 'nai';
      Object.assign(environment.nai, { model: 'nai-diffusion-5-full', comicMode: true,
        comicAnalysisMode: mode,
        ...normalizeComicRuleTabs({ comicExtraRules: '此作品专用一号规则：背景简洁。' }) });
      selectComicRuleTab(environment.nai, 2);
      updateComicRuleText(environment.nai, '此作品专用三号规则：保留蓝色围巾，突出友好的互动。');
      const build = () => buildAutoTagMessages(ctx, 0, { ...settings.autoTag, minImages: 1, maxImages: 1 }, null,
        batch.target, undefined, batch.instructions, profile, environment, 'fixed-markers');
      const text = (await build()).map(message => message.content).join('\n');
      expect(text.split(COMIC_VISUAL_RULES)).toHaveLength(2);
      expect(text).toContain('完全脱下写off:true');
      expect(text).toContain('正常跨坐');
      expect(text).toContain('正文明确侧坐、倒坐等则按正文');
      expect(text).toContain('镜头侧拍不等于人物侧坐');
      expect(text).toContain('同格存在明确互动时，用现有images[].interactions记录双方关系');
      expect(text).toContain('同一次接触中谁做什么、对方哪里接触或受力');
      expect(text.split('【NSFW画面｜按正文与本格实际可见内容写】')).toHaveLength(2);
      expect(text).toContain('抱、扶、坐等伴随姿势不能代替核心行为');
      expect(text).toContain('区分完全露出、局部露出与遮挡');
      expect(text).toContain('移位衣物写清归属、移到哪里和仍遮住哪里');
      expect(text).toContain('脸入镜才写正文支持的可见反应');
      expect(text).toContain('有正文依据且入镜才写其附着位置与可见状态');
      expect(text).toContain('角色档案的款式不能推出衣物已移位或已脱下');
      expect(text).toContain('未知的褪下位置、裸露和全脱状态不要补写');
      expect(text).toContain('准备、进行还是结束');
      expect(text).not.toContain('表情、动作只写在他自己的 characters[] 条目里');
      expect(text).toContain('cosplay是临时穿着');
      expect(text).toContain('服装/皮肤版本');
      expect(text).toContain('结束cosplay明确写cosplay:null');
      expect(text).toContain('每张图中每位cosplay穿着者的首次入镜都必须');
      expect(text).toContain('程序已确认表用于照抄完整字段，不是少写许可');
      expect(text).not.toContain('未变可省略由程序继承');
      expect(text).not.toContain('当前衣着及已知cosplay对象/作品/服装版本单列outfit');
      expect(text).toContain('不无故叠加medium shot、full body');
      expect(text).toContain('此作品专用三号规则：保留蓝色围巾，突出友好的互动。');
      expect(text).not.toContain('此作品专用一号规则');
      expect(text).toContain('连续场景沿用光源');
      expect(text).toContain('衣物仍归谁、遮到哪里');
      expect(text).toContain('只用画面讲故事');
      expect(text).not.toMatch(/六项工程检查|Text:|speech bubble|chinese text/i);
      updateComicRuleText(environment.nai, '');
      expect((await build()).map(message => message.content).join('\n')).not.toContain('此作品专用');
  });
});
