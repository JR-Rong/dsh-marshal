import { readFileSync } from 'node:fs';
import { PreCallRejection } from "../types.js";
import { attachmentText, validateOptions } from "../../agents/controls.js";
/** 硬上限：分页再多也不允许无限跟下去；超限只报告“完整性不可确认”。 */
const MAX_PAGES = 100;
const MAX_SESSIONS = 20_000;
/** DSH 升级导致签名变化时，只改这一个文件。 */
export function createDshSurface(controller, options = {}) {
    const maxPages = Math.max(1, options.maxPages ?? MAX_PAGES);
    const maxSessions = Math.max(1, options.maxSessions ?? MAX_SESSIONS);
    /**
     * 完整性只有一个证据：遍历到 `nextCursor` 缺失的终止页。
     * 页大小、页长短、条目数都不是证据；达到上限、cursor 停滞或中途取消
     * 一律返回 `unconfirmed`，绝不把残缺清单当全量。
     */
    const list = async (signal) => {
        const items = [];
        const seen = new Set();
        let cursor;
        let pages = 0;
        let completeness = 'complete';
        signal.throwIfAborted();
        for (;;) {
            let page;
            try {
                page = await controller.list(cursor === undefined ? {} : { cursor }, signal);
            }
            catch (error) {
                // 原生调用因取消而失败时没有终止页证据；其它异常仍交给调用方。
                if (signal.aborted) {
                    completeness = 'unconfirmed';
                    break;
                }
                throw error;
            }
            pages += 1;
            for (const item of page.items) {
                if (seen.has(item.sessionId))
                    continue;
                seen.add(item.sessionId);
                if (items.length >= maxSessions) {
                    completeness = 'unconfirmed';
                    break;
                }
                items.push(item);
            }
            if (completeness === 'unconfirmed')
                break;
            if (items.length >= maxSessions) {
                completeness = 'unconfirmed';
                break;
            }
            const next = page.nextCursor;
            if (next === undefined)
                break;
            // cursor 不前进会形成死循环；按不可确认处理，绝不重复请求同一页。
            if (next === cursor) {
                completeness = 'unconfirmed';
                break;
            }
            cursor = next;
            if (pages >= maxPages) {
                completeness = 'unconfirmed';
                break;
            }
            if (signal.aborted) {
                completeness = 'unconfirmed';
                break;
            }
        }
        return { items, completeness };
    };
    const controls = async (sessionId, signal) => {
        signal.throwIfAborted();
        if (!controller.selectModel)
            throw new PreCallRejection('unsupported');
        const directory = controller.modelCatalog ? undefined : options.getModelController?.();
        const read = controller.modelCatalog?.() ?? directory?.catalog?.();
        if (!read)
            throw new PreCallRejection('unsupported');
        const [catalog, sessions] = await Promise.all([read, list(signal)]);
        signal.throwIfAborted();
        const row = sessions.items.find(item => item.sessionId === sessionId);
        if (!row && sessions.completeness === 'complete')
            throw new PreCallRejection('session-unknown');
        const selection = row?.projections?.values?.modelSelection?.next ?? (row && catalog.default);
        const current = selection && { model: selection.provider + '/' + selection.model,
            ...(selection.reasoningEffort ? { reasoning: selection.reasoningEffort } : {}) };
        const models = (catalog.groups ?? []).flatMap((group) => (group.models ?? []).map((model) => ({
            id: group.id + '/' + model.id, label: group.name + ' · ' + (model.name || model.id),
            efforts: (model.reasoning?.efforts ?? []).map((effort) => effort.id),
        })));
        // 线协议只容纳 100 项，当前模型可能排在长目录末尾。
        const selected = models.findIndex(model => model.id === current?.model);
        if (selected >= 100)
            models[99] = models[selected];
        return { models: models.slice(0, 100), ...(current ? { current } : {}) };
    };
    const prompt = async ({ sessionId, text, requestId, ...extras }) => {
        const abort = new AbortController();
        if (extras.options && (extras.options.model || extras.options.reasoning)) {
            const catalog = await controls(sessionId, abort.signal);
            validateOptions(catalog, extras.options);
            const id = extras.options.model ?? catalog.current?.model;
            if (!id)
                throw new PreCallRejection('invalid-args');
            const slash = id.indexOf('/');
            await controller.selectModel({ sessionId, provider: id.slice(0, slash), model: id.slice(slash + 1),
                ...(extras.options.reasoning ? { reasoningEffort: extras.options.reasoning } : {}) });
        }
        // 不传 mode：普通 prompt 的“idle + 受理”必须由原生控制器一步完成。
        // 原生异常原样上抛：没有“受理前”证据，适配器不能自行分类成 rejected。
        return await controller.prompt({ requestId, sessionId, content: [{ type: 'text', text: attachmentText(text, extras.files) },
                ...(extras.files ?? []).filter(file => file.mime.startsWith('image/')).map(file => ({ type: 'image', mediaType: file.mime, name: file.name, data: readFileSync(file.path).toString('base64') })),
                ...(extras.images ?? []).map(img => ({ type: 'image', mediaType: img.mediaType, ...(img.name ? { name: img.name } : {}), data: img.data }))] }, abort.signal);
    };
    const activeTurn = typeof controller.activeTurn === 'function'
        ? async (sessionId) => controller.activeTurn?.(sessionId)
        : undefined;
    const cancelTurn = typeof controller.cancelTurn === 'function'
        ? async (input) => controller.cancelTurn?.(input)
        : undefined;
    return {
        controls,
        list,
        ...(typeof controller.page !== 'function' ? {} : { async history(request, signal) {
                const address = { kind: 'session', sessionId: request.sessionId };
                let page;
                let throughSeq;
                if (request.cursor === undefined) {
                    const iterator = controller.follow({ address, maxMessages: request.limit ?? 20 }, signal)[Symbol.asyncIterator]();
                    try {
                        const first = await iterator.next();
                        page = first.value;
                        if (page?.type !== 'snapshot' || !Number.isSafeInteger(page.cursor))
                            throw new Error('history snapshot unavailable');
                        throughSeq = page.cursor;
                    }
                    finally {
                        await iterator.return?.();
                    }
                }
                else {
                    const cursor = JSON.parse(request.cursor);
                    if (!Array.isArray(cursor) || cursor.length !== 2 || !cursor.every(value => Number.isSafeInteger(value) && value >= 0))
                        throw new Error('invalid history cursor');
                    throughSeq = cursor[0];
                    page = await controller.page({ address, throughSeq, beforeSeq: cursor[1], maxMessages: request.limit ?? 20 }, signal);
                }
                if (!Array.isArray(page?.records))
                    throw new Error('invalid history page');
                const events = page.records.map((record) => record.event);
                const beforeSeq = events[0]?.seq;
                return { events, hasMore: page.hasMore === true,
                    ...(page.hasMore === true && Number.isSafeInteger(beforeSeq) ? { nextCursor: JSON.stringify([throughSeq, beforeSeq]) } : {}) };
            } }),
        follow(sessionId, signal) {
            return controller.follow({ address: { kind: 'session', sessionId }, assistantStream: true }, signal);
        },
        prompt,
        ...(activeTurn === undefined ? {} : { activeTurn }),
        ...(cancelTurn === undefined ? {} : { cancelTurn }),
    };
}
