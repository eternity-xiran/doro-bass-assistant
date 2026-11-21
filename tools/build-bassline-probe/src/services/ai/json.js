"use strict";
/**
 * 模型回复里抠 JSON（纯函数，可在 Node 里断言）。
 *
 * 模型很爱在 JSON 外面包一层 ```json 代码块，或者前面加一句"好的，结果如下"，
 * 所以这里先看代码块，再退化到"取最外层花括号"。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractJsonObject = extractJsonObject;
function tryParse(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
    }
    catch {
        // 交给调用方按 null 处理
    }
    return null;
}
function extractJsonObject(text) {
    if (!text)
        return null;
    const trimmed = text.trim();
    // 1. 直接的 JSON
    const direct = tryParse(trimmed);
    if (direct)
        return direct;
    // 2. ```json ... ``` 代码块
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
        const parsed = tryParse(fenced[1].trim());
        if (parsed)
            return parsed;
    }
    // 3. 前后有解释文字：从第一个 { 开始做括号配对，取第一个完整的对象。
    //
    // 不能简单用 lastIndexOf('}')：模型有时候会输出两个对象
    // （先给 JSON，再补一段说明），那样会把两段一起切进来，解析必然失败。
    const start = trimmed.indexOf('{');
    if (start >= 0) {
        const balanced = sliceBalancedObject(trimmed, start);
        if (balanced) {
            const parsed = tryParse(balanced);
            if (parsed)
                return parsed;
        }
    }
    return null;
}
/** 从 start 位置的 `{` 起，按括号配对截出第一个完整对象（跳过字符串里的括号） */
function sliceBalancedObject(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
        const ch = text[i];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (ch === '\\')
                escaped = true;
            else if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"')
            inString = true;
        else if (ch === '{')
            depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0)
                return text.slice(start, i + 1);
        }
    }
    return null;
}
