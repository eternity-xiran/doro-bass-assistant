"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * 真实通过率探针：把提示词打到线上函数，统计「模型输出有多少能过校验」。
 *
 * 为什么要有这一步：
 *   生成层的断言只能证明「乱回时守得住」，证明不了「模型愿意照做」。
 *   提示词好不好，只能用真实调用统计——决策文档给第 2 步定的门槛是 10 次里过 7 次。
 *
 * 用法：
 *   node tools/build-bassline-probe/tools/bassline-probe.js <函数地址> [次数]
 *
 * 只读：不写文件、不改数据库、不消耗除模型调用以外的任何东西。
 */
const bassline_gen_1 = require("../src/services/ai/bassline-gen");
const ENDPOINT = process.argv[2] ?? '';
const ROUNDS = Math.max(1, Math.min(30, Number(process.argv[3] ?? 10)));
if (!ENDPOINT) {
    console.error('用法: node ... <函数地址> [次数]');
    process.exit(2);
}
/** 轮流换调、换把位、换长度，避免只测一种情况 */
function specFor(i) {
    const roots = [9, 4, 2, 7, 0, 5]; // A E D G C F
    return {
        rootPc: roots[i % roots.length],
        bars: i % 3 === 2 ? 2 : 1,
        startFret: i % 4 === 3 ? 5 : 0,
        spanFret: 7,
        bpm: 60 + (i % 5) * 10,
    };
}
async function ask(spec) {
    const res = await fetch(`${ENDPOINT.replace(/\/$/, '')}/ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            type: 'ai',
            messages: [
                { role: 'system', content: bassline_gen_1.BASSLINE_GEN_SYSTEM_PROMPT },
                { role: 'user', content: (0, bassline_gen_1.buildBasslineUserMessage)(spec) },
            ],
        }),
        signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    const body = (await res.json());
    const text = body.choices?.[0]?.message?.content ?? body.content ?? '';
    if (!text)
        throw new Error('回复里没有 content');
    return text;
}
async function main() {
    console.log(`端点 ${ENDPOINT}  共 ${ROUNDS} 次\n`);
    const codes = {};
    let ok = 0;
    for (let i = 0; i < ROUNDS; i += 1) {
        const spec = specFor(i);
        const label = `#${String(i + 1).padStart(2)} 根音${spec.rootPc} ${spec.bars}小节 ${spec.startFret}–${spec.startFret + (spec.spanFret ?? 7)}品`;
        try {
            const reply = await ask(spec);
            const picked = (0, bassline_gen_1.pickBassline)(reply, spec);
            if (picked.ok) {
                ok += 1;
                const names = picked.notes.map((n) => n.name).join(' ');
                console.log(`✓ ${label}  ${names}`);
            }
            else {
                codes[picked.code] = (codes[picked.code] ?? 0) + 1;
                console.log(`✗ ${label}  [${picked.code}] ${picked.message}`);
                console.log(`    原始回复: ${reply.slice(0, 160).replace(/\s+/g, ' ')}`);
            }
        }
        catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            codes['request'] = (codes['request'] ?? 0) + 1;
            console.log(`✗ ${label}  请求失败: ${msg}`);
        }
    }
    const rate = (ok / ROUNDS) * 100;
    console.log(`\n通过 ${ok}/${ROUNDS} = ${rate.toFixed(0)}%  ${rate >= 70 ? '✅ 达标' : '❌ 未达标（门槛 70%）'}`);
    const entries = Object.entries(codes).sort((a, b) => b[1] - a[1]);
    if (entries.length) {
        console.log('失败分布:');
        for (const [k, v] of entries)
            console.log(`  ${k}: ${v}`);
    }
    // 参考：可用音集合有多大（集合太大时模型更容易跑偏）
    const spec0 = specFor(0);
    console.log(`\n参考：0 号用例可用音 ${(0, bassline_gen_1.allowedMidisFor)(spec0).length} 个`);
}
void main();
