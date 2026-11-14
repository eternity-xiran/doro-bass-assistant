/**
 * 模型回复里抠 JSON（纯函数，可在 Node 里断言）。
 *
 * 模型很爱在 JSON 外面包一层 ```json 代码块，或者前面加一句"好的，结果如下"，
 * 所以这里先看代码块，再退化到"取最外层花括号"。
 */

function tryParse(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 交给调用方按 null 处理
  }
  return null;
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const trimmed = text.trim();

  // 1. 直接的 JSON
  const direct = tryParse(trimmed);
  if (direct) return direct;

  // 2. ```json ... ``` 代码块
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed) return parsed;
  }

  // 3. 前后有解释文字：取最外层花括号
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return tryParse(trimmed.slice(start, end + 1));
  }
  return null;
}
