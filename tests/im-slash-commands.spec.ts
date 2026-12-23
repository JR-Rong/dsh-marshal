import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// IM 网关在 plugin-build/lib/src/im 下是纯 JS（随插件打包），这里按运行时路径动态载入，
// 避免给插件产物手写 .d.ts；解析/校验逻辑本身与宿主无关。
interface SlashCommand { name: string; rawName: string; arg: string; raw: string }
interface ModelEntry { id: string; label?: string; efforts?: string[] }
type ModelResolution =
    | { ok: true; model: ModelEntry }
    | { ok: false; reason: 'missing' | 'ambiguous'; candidates: string[] }
type EffortCheck =
    | { ok: true; effort: string; allowed: string[] }
    | { ok: false; reason: 'missing' | 'invalid'; allowed: string[] }
interface SlashModule {
    DEFAULT_EFFORTS: readonly string[]
    modelEffortsOf: (model?: { efforts?: string[] }) => string[]
    normalizeEffort: (input: unknown, allowed?: string[]) => EffortCheck
    parseSlashCommand: (text: unknown) => SlashCommand | null
    resolveModelChoice: (models: ModelEntry[], input: string) => ModelResolution
}
interface ImConfigState { peerPrefs: Record<string, { model?: string; effort?: string }> }
interface ImConfigStore { read: () => ImConfigState; update: (mutator: (state: ImConfigState) => void) => unknown }

const moduleUrl = (name: string) => new URL(`../plugin-build/lib/src/im/${name}`, import.meta.url).href
const slashes = (await import(moduleUrl('slash-commands.js'))) as unknown as SlashModule
const { createImConfigStore } = (await import(moduleUrl('gateway.js'))) as unknown as {
    createImConfigStore: (rootDir?: string) => ImConfigStore
}

const MODELS: ModelEntry[] = [
    { id: 'deepseek/deepseek-flash', label: 'deepseek · DeepSeek Flash', efforts: ['off', 'low', 'high', 'max'] },
    { id: 'openai/gpt-5', label: 'openai · GPT-5', efforts: ['low', 'medium', 'high'] },
    { id: 'other/gpt-5', label: 'other · GPT-5', efforts: ['low', 'high'] },
]

describe('parseSlashCommand', () => {
    it('识别命令名与参数', () => {
        expect(slashes.parseSlashCommand('/model')).toEqual({ name: 'model', rawName: 'model', arg: '', raw: '/model' })
        expect(slashes.parseSlashCommand('/model deepseek/deepseek-flash')).toEqual({
            name: 'model', rawName: 'model', arg: 'deepseek/deepseek-flash', raw: '/model deepseek/deepseek-flash',
        })
        expect(slashes.parseSlashCommand('/effort   high  ')?.arg).toBe('high')
        expect(slashes.parseSlashCommand('/MODEL DeepSeek/Flash')?.name).toBe('model')
        expect(slashes.parseSlashCommand('/MODEL DeepSeek/Flash')?.arg).toBe('DeepSeek/Flash')
        expect(slashes.parseSlashCommand('/帮助')?.name).toBe('帮助')
        expect(slashes.parseSlashCommand('/think on')?.arg).toBe('on')
    })

    it('普通聊天与路径不误判', () => {
        expect(slashes.parseSlashCommand('你好')).toBeNull()
        expect(slashes.parseSlashCommand('/Users/rongjianrui/file.txt')).toBeNull()
        expect(slashes.parseSlashCommand('http://127.0.0.1:1/x')).toBeNull()
        expect(slashes.parseSlashCommand('')).toBeNull()
        expect(slashes.parseSlashCommand(undefined)).toBeNull()
    })
})

describe('resolveModelChoice', () => {
    it('provider/model 与裸 model 都能命中', () => {
        expect(slashes.resolveModelChoice(MODELS, 'deepseek/deepseek-flash')).toMatchObject({ ok: true, model: MODELS[0] })
        expect(slashes.resolveModelChoice(MODELS, 'DeepSeek/DeepSeek-Flash')).toMatchObject({ ok: true, model: MODELS[0] })
        expect(slashes.resolveModelChoice(MODELS, 'deepseek-flash')).toMatchObject({ ok: true, model: MODELS[0] })
    })

    it('裸名对应多个 provider 时要求带前缀', () => {
        expect(slashes.resolveModelChoice(MODELS, 'gpt-5')).toEqual({
            ok: false, reason: 'ambiguous', candidates: ['openai/gpt-5', 'other/gpt-5'],
        })
    })

    it('不存在或空目录如实报 missing', () => {
        expect(slashes.resolveModelChoice(MODELS, 'nope')).toEqual({ ok: false, reason: 'missing', candidates: [] })
        expect(slashes.resolveModelChoice([], 'deepseek-flash')).toEqual({ ok: false, reason: 'missing', candidates: [] })
        expect(slashes.resolveModelChoice(MODELS, '')).toEqual({ ok: false, reason: 'missing', candidates: [] })
    })
})

describe('normalizeEffort', () => {
    it('白名单内通过，大小写归一', () => {
        expect(slashes.normalizeEffort('high', ['off', 'low', 'high', 'max'])).toEqual({
            ok: true, effort: 'high', allowed: ['off', 'low', 'high', 'max'],
        })
        expect(slashes.normalizeEffort('OFF', ['off', 'low', 'high', 'max'])).toMatchObject({ ok: true, effort: 'off' })
    })

    it('非法值与缺参给明确报错和可选档位', () => {
        const invalid = slashes.normalizeEffort('medium', ['off', 'low', 'high', 'max'])
        expect(invalid).toMatchObject({ ok: false, reason: 'invalid', allowed: ['off', 'low', 'high', 'max'] })
        expect(slashes.normalizeEffort('', ['low', 'high'])).toMatchObject({ ok: false, reason: 'missing' })
        // 目录自带档位优先，不把别的模型的档位当合法值。
        expect(slashes.normalizeEffort('max', ['none', 'low', 'medium', 'high']).ok).toBe(false)
    })

    it('目录缺省时回退通用档位', () => {
        expect(slashes.modelEffortsOf({})).toEqual([...slashes.DEFAULT_EFFORTS])
        expect(slashes.modelEffortsOf({ efforts: [] })).toEqual([...slashes.DEFAULT_EFFORTS])
        expect(slashes.modelEffortsOf({ efforts: ['Low', 'high'] })).toEqual(['low', 'high'])
        expect(slashes.normalizeEffort('max', []).ok).toBe(true)
    })
})

describe('peerPrefs 持久化', () => {
    it('写入 im/config.json，重启（重建 store）后仍在', () => {
        const dir = mkdtempSync(join(tmpdir(), 'marshal-im-prefs-'))
        try {
            expect(createImConfigStore(dir).read().peerPrefs).toEqual({})
            createImConfigStore(dir).update(state => {
                state.peerPrefs['wechat:peer-1'] = { model: 'deepseek/deepseek-flash', effort: 'max' }
            })
            expect(createImConfigStore(dir).read().peerPrefs['wechat:peer-1']).toEqual({
                model: 'deepseek/deepseek-flash', effort: 'max',
            })
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
