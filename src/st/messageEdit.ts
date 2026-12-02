import { getContext, type STContext, type STMessage } from '@/st/context';
import { parseImageTags, parseImageTagContent } from '@/st/imageTagRegex';

/** Retry formatting only while the originating chat and message still own this floor. */
export async function ensureFloorRendered(context: STContext, message: STMessage, floor: number, chatId = context.getCurrentChatId()): Promise<boolean> {
  const owned = () => { const ctx = getContext(); return !!ctx && ctx.getCurrentChatId() === chatId && !!ctx.chat[floor] && isSameMessage(ctx.chat[floor], message); };
  const count = () => document.querySelectorAll(`#chat .mes[mesid="${floor}"] div[data-bbi-slot]`).length;
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  await wait(150);
  if (!owned()) return false;
  let expected = parseImageTags(getContext()!.chat[floor].mes).length;
  if (count() >= expected) return true;
  try { await context.updateMessageBlock?.(floor, getContext()!.chat[floor], { rerenderMessage: true }); } catch {}
  await wait(250);
  if (!owned()) return false;
  expected = parseImageTags(getContext()!.chat[floor].mes).length;
  if (count() >= expected) return true;
  console.warn('[BBI][AutoTagDebug] render:missing-anchors', { floor, expected, count: count() });
  // A full reload can replace message objects; the stable message identity is rechecked afterwards.
  try { await context.reloadCurrentChat?.(); } catch {}
  await wait(350);
  return owned() && count() >= expected;
}

function findMessage(floor: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#chat .mes[mesid="${floor}"]`);
}

function activeEditorText(floor: number): string | null {
  return findMessage(floor)?.querySelector<HTMLTextAreaElement>('#curEditTextarea')?.value ?? null;
}

function currentSwipeId(message: STMessage): number | null {
  if (!Array.isArray(message.swipes)) return null;
  return typeof message.swipe_id === 'number' ? message.swipe_id : 0;
}

function setMessageText(message: STMessage, text: string): void {
  message.mes = text;
  const swipeId = currentSwipeId(message);
  if (swipeId === null || !message.swipes || swipeId < 0 || swipeId >= message.swipes.length) return;
  message.swipes[swipeId] = text;
}

function settleActiveEditor(floor: number, text: string): boolean {
  const message = findMessage(floor);
  const editor = message?.querySelector<HTMLTextAreaElement>('#curEditTextarea');
  if (!message || !editor) return false;

  editor.value = text;
  message.querySelector<HTMLElement>('.mes_edit_cancel')?.click();
  return true;
}

async function emitMessageEvent(context: STContext, event: string | undefined, floor: number): Promise<void> {
  if (event && context.eventSource.emit) await context.eventSource.emit(event, floor);
}

async function refreshRenderedMessage(context: STContext, message: STMessage, floor: number): Promise<void> {
  if (!findMessage(floor)) return;
  if (typeof context.updateMessageBlock === 'function') {
    try {
      await context.updateMessageBlock(floor, message, { rerenderMessage: true });
      return;
    } catch {
      // 局部刷新失败时再退回整段聊天重载。
    }
  }
  await context.reloadCurrentChat?.();
}

export type ApplyMessageResult =
  | 'saved'
  | 'chat-changed'
  | 'floor-changed'
  | 'swipe-changed'
  | 'build-failed'
  | 'unavailable';

export interface MessageExtraUpdate {
  key: string;
  /** undefined = 删除该键。 */
  value: unknown;
}

/** Existing slot contents can change without replacing the surrounding message DOM. */
export function sameImageSlotLayout(before: string, after: string): boolean {
  const oldTags = parseImageTags(before), newTags = parseImageTags(after);
  if (!oldTags.length || oldTags.length !== newTags.length) return false;
  let oldBody = before, newBody = after;
  for (let i = 0; i < oldTags.length; i++) {
    const id = parseImageTagContent(oldTags[i]).slotId;
    if (!id || id !== parseImageTagContent(newTags[i]).slotId) return false;
    oldBody = oldBody.replace(oldTags[i], '\u0000BBI_SLOT\u0000');
    newBody = newBody.replace(newTags[i], '\u0000BBI_SLOT\u0000');
  }
  return oldBody === newBody;
}

function sameExtra(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/**
 * 判断槽位里的消息还是不是请求开始时那一条。
 *
 * 不用对象引用比对:别的插件改正文时常整体替换消息对象(chat[i] = {...chat[i], mes})，
 * 引用比对会把这种「同一条消息、只是换了个壳」误判成楼层变化,连带整次分析作废。
 * send_date 在消息创建时定死、编辑不变,配 name 足以认人;删楼导致索引平移时
 * send_date 必然不同,该拦的照样拦住。旧消息没有 send_date 时退回引用比对。
 */
export function isSameMessage(message: STMessage, expected: STMessage): boolean {
  if (message === expected) return true;
  if (!expected.send_date) return false;
  return message.send_date === expected.send_date && message.name === expected.name;
}

/**
 * 以 compare-and-swap 方式修改消息正文和一个 extra 键。
 *
 * 身份检查(聊天 / 消息 / swipe)一致才落盘;正文内容本身**不**参与比对——正文由
 * buildNext 基于「落盘那一刻的真实正文」现算,别的插件在分析期间做的修改因此得以保留，
 * 而不是被请求开始时的旧快照覆盖。buildNext 返回 null 表示它认为这次不该写。
 * 保存失败时同时回滚正文与 extra，避免留下半写状态。
 */
export async function applyMessageText(
  floor: number,
  buildNext: (currentText: string) => string | null,
  expectedChatId: string,
  expectedSwipeId: number | null,
  expectedMessage?: STMessage,
  extraUpdate?: MessageExtraUpdate,
  options: { refresh?: 'image-slots'; afterSave?: () => void; chatMetadataUpdate?: MessageExtraUpdate } = {},
): Promise<ApplyMessageResult> {
  const context = getContext();
  if (!context?.saveChat) return 'unavailable';
  if (context.getCurrentChatId?.() !== expectedChatId) return 'chat-changed';

  const message = context.chat?.[floor];
  if (!message) return 'unavailable';
  if (expectedMessage && !isSameMessage(message, expectedMessage)) return 'floor-changed';
  if (currentSwipeId(message) !== expectedSwipeId) return 'swipe-changed';

  // 编辑框开着时它才是正文的活口径(用户改了还没确认),落盘基底以它为准
  const editorText = activeEditorText(floor);
  const currentText = editorText ?? message.mes;
  const nextText = buildNext(currentText);
  if (nextText === null) return 'build-failed';

  const textChanged = nextText !== message.mes;
  const extraChanged = !!extraUpdate && !sameExtra(message.extra?.[extraUpdate.key], extraUpdate.value);
  const metadata = context.chatMetadata;
  const metadataUpdate = options.chatMetadataUpdate;
  if (metadataUpdate && !metadata) return 'unavailable';
  const previousMetadata = metadataUpdate ? metadata[metadataUpdate.key] : undefined;
  const metadataChanged = !!metadataUpdate && !sameExtra(previousMetadata, metadataUpdate.value);
  const afterSave = () => { try { options.afterSave?.(); } catch (error) { console.warn('[柏宝绘] 正文已保存，自动出图启动失败', error); } };
  if (!textChanged && !extraChanged && !metadataChanged) { afterSave(); return 'saved'; }
  // Caller hydrates the existing Vue cards. Emitting edit events here would let the host
  // replace .mes_text again, destroying those anchors and moving the reader's viewport.
  const patchSlots = options.refresh === 'image-slots' && sameImageSlotLayout(currentText, nextText);

  const previousText = message.mes;
  const previousExtra = message.extra;
  const swipeId = currentSwipeId(message);
  const previousSwipeText = swipeId !== null ? message.swipes?.[swipeId] : undefined;
  setMessageText(message, nextText);
  if (extraUpdate) {
    const nextExtra = { ...(message.extra ?? {}) };
    if (extraUpdate.value === undefined) delete nextExtra[extraUpdate.key];
    else nextExtra[extraUpdate.key] = extraUpdate.value;
    message.extra = nextExtra;
  }
  if (metadataChanged) {
    if (metadataUpdate.value === undefined) delete metadata[metadataUpdate.key];
    else metadata[metadataUpdate.key] = metadataUpdate.value;
  }

  try {
    await context.saveChat();
  } catch (error) {
    message.mes = previousText;
    message.extra = previousExtra;
    if (swipeId !== null && message.swipes && swipeId >= 0 && swipeId < message.swipes.length) {
      message.swipes[swipeId] = previousSwipeText ?? previousText;
    }
    if (metadataChanged && metadata[metadataUpdate.key] === metadataUpdate.value) {
      if (previousMetadata === undefined) delete metadata[metadataUpdate.key];
      else metadata[metadataUpdate.key] = previousMetadata;
    }
    throw error;
  }

  const live = getContext();
  if (!live || live.getCurrentChatId() !== expectedChatId) return 'chat-changed';
  if (!live.chat[floor] || !isSameMessage(live.chat[floor], message)) return 'floor-changed';
  if (currentSwipeId(live.chat[floor]) !== expectedSwipeId) return 'swipe-changed';

  // Saved-task dispatch must precede host rendering/events, which may wait for visible DOM.
  afterSave();
  if (patchSlots) {
    const editor = findMessage(floor)?.querySelector<HTMLTextAreaElement>('#curEditTextarea');
    if (editor && editor.value === editorText) editor.value = nextText;
    return 'saved';
  }
  if (!textChanged) return 'saved';

  await emitMessageEvent(context, context.eventTypes.MESSAGE_EDITED, floor).catch(error => {
    console.warn('[柏宝绘] tag 已保存，但 MESSAGE_EDITED 事件发送失败', error);
  });
  if (!settleActiveEditor(floor, message.mes)) {
    await refreshRenderedMessage(context, message, floor).catch(error => {
      console.warn('[柏宝绘] tag 已保存，但楼层刷新失败', error);
    });
    await emitMessageEvent(context, context.eventTypes.MESSAGE_UPDATED, floor).catch(error => {
      console.warn('[柏宝绘] tag 已保存，但 MESSAGE_UPDATED 事件发送失败', error);
    });
  }
  return 'saved';
}
