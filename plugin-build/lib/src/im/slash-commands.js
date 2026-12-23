// [marshal-im] IM 斜杠命令的纯解析/校验层。
// 这里刻意不依赖宿主、网络与 fs：命令在网关里拦截，解析与白名单校验必须可单测。

/** deepseek-flash 等 DSH 模型通用的思考强度档位（宿主目录缺省时的兜底）。 */
export const DEFAULT_EFFORTS = Object.freeze(['off', 'low', 'high', 'max']);

/**
 * 识别一条 IM 文本是不是斜杠命令。
 * 与历史行为一致：整条文本必须是 `/命令 参数`；`/Users/xxx` 这类路径不会被误判。
 * @returns {{ name: string, rawName: string, arg: string, raw: string } | null}
 */
export function parseSlashCommand(text) {
    if (typeof text !== 'string') return null;
    const raw = text.trim();
    const match = /^\/([a-zA-Z\u4e00-\u9fa5][a-zA-Z0-9_\u4e00-\u9fa5-]*)(?:\s+([\s\S]*))?$/.exec(raw);
    if (!match) return null;
    return { name: match[1].toLowerCase(), rawName: match[1], arg: (match[2] || '').trim(), raw };
}

/** 模型目录里该模型支持的思考档位；目录没给就用通用兜底。 */
export function modelEffortsOf(model) {
    const efforts = Array.isArray(model?.efforts)
        ? model.efforts.filter(effort => typeof effort === 'string' && effort.trim() !== '').map(effort => effort.trim().toLowerCase())
        : [];
    return efforts.length > 0 ? [...new Set(efforts)] : [...DEFAULT_EFFORTS];
}

/**
 * 把用户输入的 `provider/model` 或裸 `model` 解析成目录中的一项。
 * @returns {{ ok: true, model: object } | { ok: false, reason: 'missing' | 'ambiguous', candidates: string[] }}
 */
export function resolveModelChoice(models, input) {
    const wanted = String(input || '').trim();
    const list = Array.isArray(models) ? models.filter(model => model && typeof model.id === 'string' && model.id !== '') : [];
    if (!wanted || list.length === 0) return { ok: false, reason: 'missing', candidates: [] };
    const lower = wanted.toLowerCase();
    const exact = list.find(model => model.id === wanted) || list.find(model => model.id.toLowerCase() === lower);
    if (exact) return { ok: true, model: exact };
    if (!wanted.includes('/')) {
        const matches = list.filter(model => String(model.id.split('/').pop() || '').toLowerCase() === lower);
        if (matches.length === 1) return { ok: true, model: matches[0] };
        if (matches.length > 1) return { ok: false, reason: 'ambiguous', candidates: matches.map(model => model.id) };
    }
    return { ok: false, reason: 'missing', candidates: [] };
}

/**
 * 校验思考强度是否在模型白名单内。
 * @returns {{ ok: true, effort: string, allowed: string[] } | { ok: false, reason: 'missing' | 'invalid', allowed: string[] }}
 */
export function normalizeEffort(input, allowedEfforts) {
    const allowed = Array.isArray(allowedEfforts)
        ? [...new Set(allowedEfforts.filter(effort => typeof effort === 'string' && effort.trim() !== '').map(effort => effort.trim().toLowerCase()))]
        : [];
    const effective = allowed.length > 0 ? allowed : [...DEFAULT_EFFORTS];
    const wanted = String(input || '').trim().toLowerCase();
    if (!wanted) return { ok: false, reason: 'missing', allowed: effective };
    const hit = effective.find(effort => effort === wanted);
    return hit ? { ok: true, effort: hit, allowed: effective } : { ok: false, reason: 'invalid', allowed: effective };
}
