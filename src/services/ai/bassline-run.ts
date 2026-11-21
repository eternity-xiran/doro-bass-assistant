/**
 * 生成编排：一次「问模型 → 校验 → 组装」，失败就退到规则课。
 *
 * ============================================================
 * 为什么 chat 是参数而不是直接 import aiChat
 * ============================================================
 * `aiChat` 会经 config → storage → expo-secure-store，在 Node 里 import 就挂。
 * 把它做成注入的依赖，这一层就能在断言里跑：成功、校验失败、网络失败、
 * 两次都失败退兜底——四条路径都能验证，而不用真的发请求。
 *
 * ============================================================
 * 重试策略
 * ============================================================
 * 校验失败只重试一次。理由：模型对同一个提示词的第二遍通常只做微小改动，
 * 多试几次既费钱又拖时间；而 100 次实测下来的失败集中在"首音不是根音"，
 * 这类错误重试一次的有效率约一半，第二次仍不过就说明这次运气不好。
 * 网络/额度失败不重试——那是外部状态，重试只会更慢。
 */
import type { FretNote } from '../fretboard';
import { midiToName } from '../fretboard';
import { BASSLINE_GEN_SYSTEM_PROMPT, buildBasslineUserMessage, pickBassline, ruleFallbackNotes } from './bassline-gen';
import type { BasslineSpec } from './bassline-gen';
import { makeGeneratedLesson, registerGeneratedLesson } from '../generated-lessons';
import type { GeneratedSource } from '../generated-lessons';
import type { Lesson } from '../../types/bass';

/** 只依赖"发一句话、拿回一段文本"，具体走哪个客户端由调用方决定 */
export type ChatFn = (params: { system: string; user: string }) => Promise<
  { ok: true; text: string } | { ok: false; error: string }
>;

export type GenerateInput = {
  spec: BasslineSpec;
  rootName: string;
  chat: ChatFn;
  /** 最多尝试几次（含首次）。默认 2 */
  maxAttempts?: number;
  /** 自适应的理由，透传进练习页说明 */
  note?: string;
};

export type GenerateOutcome = {
  lesson: Lesson;
  source: GeneratedSource;
  attempts: number;
  /** 走兜底时，最后一次失败的原因码（便于埋点与排查） */
  failCode?: string;
  /** 走兜底时，最后一次失败的说明 */
  failMessage?: string;
};

export async function generateBasslineLesson(input: GenerateInput): Promise<GenerateOutcome> {
  const { spec, rootName, chat } = input;
  const maxAttempts = Math.max(1, Math.min(3, input.maxAttempts ?? 2));

  let lastCode = 'unknown';
  let lastMessage = '未执行';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let reply: string;
    try {
      const res = await chat({ system: BASSLINE_GEN_SYSTEM_PROMPT, user: buildBasslineUserMessage(spec) });
      if (!res.ok) {
        // 网络 / 额度 / 未配置：外部状态，重试没意义，直接退兜底
        lastCode = 'chat_failed';
        lastMessage = res.error;
        break;
      }
      reply = res.text;
    } catch (e) {
      lastCode = 'chat_threw';
      lastMessage = e instanceof Error ? e.message : String(e);
      break;
    }

    const picked = pickBassline(reply, spec);
    if (picked.ok) {
      const lesson = registerGeneratedLesson(
        makeGeneratedLesson({ spec, notes: picked.notes, source: 'ai', rootName, note: input.note }),
      );
      return { lesson, source: 'ai', attempts: attempt };
    }
    lastCode = picked.code;
    lastMessage = picked.message;
  }

  // 兜底：模型不可用也要能练
  const fallback: FretNote[] = ruleFallbackNotes(spec);
  const notes = fallback.length > 0 ? fallback : [];
  if (notes.length === 0) {
    throw new Error(`生成失败且无法兜底（${lastCode}: ${lastMessage}）`);
  }
  const lesson = registerGeneratedLesson(
    makeGeneratedLesson({ spec, notes, source: 'rule-fallback', rootName, note: input.note }),
  );
  return {
    lesson,
    source: 'rule-fallback',
    attempts: maxAttempts,
    failCode: lastCode,
    failMessage: lastMessage,
  };
}

/** 从根音音级拼出显示名，例如 9 → "A" */
export function rootNameOf(rootPc: number): string {
  return midiToName(33 + ((((Math.round(rootPc) % 12) + 12) % 12) - 9 + 12) % 12).slice(0, -1);
}
