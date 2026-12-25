/**
 * Dynamic resolver for DeepSeek Harness host runtime packages.
 * Embedded plugins (dsh-agents, task-board) run inside the DSH host process,
 * including when dsh-marshal is mounted from an external link: directory or
 * strict pnpm package layout where @deepseek-ai/* are not local dependencies.
 * Also supplies pure-JS fallbacks so standalone `node --test` suites run cleanly.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { specToJsonSchema } from './tools/schema.js';

function candidateAnchors() {
    const out = [];
    if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR) {
        out.push(join(process.env.DSH_INSTALL_DIR, 'package.json'));
    }
    if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
        out.push(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
    }
    if (typeof process.argv?.[1] === 'string' && isAbsolute(process.argv[1])) {
        out.push(process.argv[1]);
    }
    return out;
}

async function loadHostModule(specifier) {
    try {
        return await import(specifier);
    }
    catch {
        for (const anchor of candidateAnchors()) {
            try {
                const req = createRequire(anchor);
                const resolved = req.resolve(specifier);
                return await import(pathToFileURL(resolved).href);
            }
            catch { /* try next anchor */ }
        }
    }
    return undefined;
}

function createFallbackSchemastery() {
    const makeSchema = (defaultVal) => {
        let def = defaultVal;
        const fn = (input) => (input === undefined ? def : input);
        fn.default = (v) => { def = v; return fn; };
        fn.volatile = () => fn;
        fn.description = () => fn;
        fn.min = () => fn;
        fn.max = () => fn;
        fn.step = () => fn;
        fn.required = () => fn;
        return fn;
    };
    const z = (input) => input;
    z.object = (shape = {}) => {
        const fn = (input = {}) => {
            const src = input && typeof input === 'object' ? input : {};
            const out = { ...src };
            for (const [k, field] of Object.entries(shape)) {
                if (out[k] === undefined && typeof field === 'function') out[k] = field(undefined);
            }
            return out;
        };
        fn.default = () => fn;
        fn.volatile = () => fn;
        fn.description = () => fn;
        fn.required = () => fn;
        return fn;
    };
    z.boolean = () => makeSchema(false);
    z.string = () => makeSchema('');
    z.number = () => makeSchema(0);
    z.natural = () => makeSchema(0);
    z.array = () => makeSchema([]);
    z.union = () => makeSchema(undefined);
    z.const = (v) => makeSchema(v);
    z.transform = (_inner, map) => (v) => map(v);
    return z;
}

function fallbackDefineTool(options) {
    const rawParams = options.parameters;
    const parameters = rawParams && typeof rawParams === 'object' && rawParams.type === 'object' && rawParams.properties
        ? rawParams
        : specToJsonSchema(rawParams ?? {});
    return {
        ...options,
        parameters,
    };
}

function fallbackCreateUserMessage(input) {
    return Object.freeze({
        ...structuredClone(input),
        role: 'user',
        id: randomUUID(),
    });
}

const [schemasteryMod, toolsMod, llmMod, cordisMod] = await Promise.all([
    loadHostModule('@deepseek-ai/schemastery'),
    loadHostModule('@deepseek-ai/dsh-tools'),
    loadHostModule('@deepseek-ai/dsh-llm'),
    loadHostModule('@deepseek-ai/cordis'),
]);

export const z = schemasteryMod?.default ?? schemasteryMod ?? createFallbackSchemastery();
export const defineTool = toolsMod?.defineTool ?? fallbackDefineTool;
export const createUserMessage = llmMod?.createUserMessage ?? fallbackCreateUserMessage;
export const ReasoningEffortId = llmMod?.ReasoningEffortId ?? ((value) => String(value));
export const Context = cordisMod?.Context ?? Object.freeze({ filter: Symbol.for('cordis.filter') });
