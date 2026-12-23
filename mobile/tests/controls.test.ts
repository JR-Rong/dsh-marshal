import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MarshalApi, buildPromptArgs, formatTokens, parseControls, parseUploadReceipt,
  planUploadChunks, randomUuid,
} from '../src/lib/marshal.ts'
import { sessionModelInfo } from '../src/lib/chat-ui.ts'

test('parseControls 读取命令结果里的 controls', () => {
  const parsed = parseControls({
    controls: {
      models: [
        { id: 'deepseek-account/deepseek-flash', label: 'Flash', efforts: ['off', 'low', 'high'] },
        { id: 'm2', label: '', efforts: ['off', 7] },
      ],
      current: { model: 'deepseek-account/deepseek-flash', reasoning: 'low' },
    },
  })
  assert.deepEqual(parsed, {
    models: [
      { id: 'deepseek-account/deepseek-flash', label: 'Flash', efforts: ['off', 'low', 'high'] },
      { id: 'm2', label: 'm2', efforts: ['off'] },
    ],
    current: { model: 'deepseek-account/deepseek-flash', reasoning: 'low' },
  })
})

test('parseControls 兼容直接对象与缺省 current', () => {
  assert.deepEqual(parseControls({ models: [{ id: 'a', label: 'A', efforts: [] }] }), {
    models: [{ id: 'a', label: 'A', efforts: [] }],
    current: {},
  })
})

test('parseControls 拒绝坏输入', () => {
  assert.equal(parseControls(null), null)
  assert.equal(parseControls('x'), null)
  assert.equal(parseControls([]), null)
  assert.equal(parseControls({}), null)
  assert.equal(parseControls({ controls: { models: [null, { id: '' }] } }), null)
  assert.deepEqual(parseControls({ models: [null, { id: '' }, { id: 'ok', label: 'OK' }] }), {
    models: [{ id: 'ok', label: 'OK', efforts: [] }],
    current: {},
  })
})

const session = { deviceId: 'computer', agent: 'dsh', sessionId: 's' }
test('已配对手机区分旧版 Hub 权限拒绝、未开放能力、无效结果和空目录', async t => {
  const api = new MarshalApi({ hubUrl: 'https://hub.example', token: 'mph1.test-only' })
  let status = 403
  let body: unknown = { ok: false, code: 'forbidden' }
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { op, target } = JSON.parse(String(init.body))
    assert.deepEqual(target, session)
    assert.ok(op === 'controls' || op === 'upload')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mph1.test-only')
    return Response.json(body, { status })
  })
  const denied = await api.controls(session)
  assert.ok(!denied.ok && denied.status === 403 && denied.message.includes('读取模型目录'))
  const upload = await api.command('upload', session, {})
  assert.ok(!upload.ok && upload.message.includes('上传附件'))
  status = 400
  body = { ok: false, code: 'unsupported' }
  const unsupported = await api.controls(session)
  assert.ok(!unsupported.ok && unsupported.message.includes('未开放模型目录'))
  status = 200
  body = { ok: true, status: 'accepted', result: {} }
  const unavailable = await api.controls(session)
  assert.ok(!unavailable.ok && unavailable.error === 'malformed')
  body = { ok: true, status: 'accepted', result: { controls: { models: [] } } }
  assert.deepEqual(await api.controls(session), { ok: true, data: { models: [], current: {} } })
})

test('智能体预设只属于本机直连会话且不冒充当前模型', () => {
  const roster = [{ id: 'a', name: '助手', deviceId: 'computer', directSessionId: 's', model: 'provider/flash' }]
  const info = sessionModelInfo(session, roster, null, '', '')
  assert.deepEqual(info, { id: '', label: '', preset: 'provider/flash', effort: '', efforts: [] })
  for (const change of [{ deviceId: 'other' }, { sessionId: 'workspace' }, { agent: 'codex' }]) {
    assert.equal(sessionModelInfo({ ...session, ...change }, roster, null, '', '').preset, undefined)
  }
  const controls = {
    current: { model: 'provider/pro', reasoning: 'high' },
    models: [{ id: 'provider/pro', label: 'Pro', efforts: ['high'] }, { id: 'provider/flash', label: 'Flash', efforts: ['off'] }],
  }
  const current = sessionModelInfo(session, roster, controls, '', '')
  assert.equal(current.preset, undefined)
  assert.equal(current.label, 'Pro')
  assert.equal(current.effort, 'high')
  assert.equal(sessionModelInfo(session, roster, controls, 'provider/flash', '').effort, '')
  assert.equal(sessionModelInfo(session, roster, controls, 'provider/flash', 'off').effort, 'off')
})

test('buildPromptArgs 只在有值时带 options / attachments', () => {
  assert.deepEqual(buildPromptArgs('hi'), { text: 'hi' })
  assert.deepEqual(buildPromptArgs('hi', { model: 'm', reasoning: 'low' }), {
    text: 'hi', options: { model: 'm', reasoning: 'low' },
  })
  assert.deepEqual(buildPromptArgs('hi', { model: '', reasoning: ' low ' }), {
    text: 'hi', options: { reasoning: 'low' },
  })
  assert.deepEqual(buildPromptArgs('hi', {}, ['a', 'b']), { text: 'hi', attachments: ['a', 'b'] })
  assert.deepEqual(buildPromptArgs('hi', {}, []), { text: 'hi' })
})

test('planUploadChunks 覆盖全部字节且末片收尾', () => {
  assert.deepEqual(planUploadChunks(0), [{ offset: 0, length: 0 }])
  assert.deepEqual(planUploadChunks(3, 2), [{ offset: 0, length: 2 }, { offset: 2, length: 1 }])
  const size = 600 * 1024
  const chunks = planUploadChunks(size)
  assert.equal(chunks[0].offset, 0)
  assert.equal(chunks.reduce((sum, chunk) => sum + chunk.length, 0), size)
  assert.ok(chunks.every((chunk) => chunk.length <= 256 * 1024))
  assert.equal(chunks.at(-1)!.offset + chunks.at(-1)!.length, size)
})

test('parseUploadReceipt 校验 attachmentId 与 complete', () => {
  assert.deepEqual(parseUploadReceipt({ attachmentId: 'x', bytes: 3, complete: true }), {
    attachmentId: 'x', bytes: 3, complete: true,
  })
  assert.equal(parseUploadReceipt({ attachmentId: '', bytes: 3, complete: true }), null)
  assert.equal(parseUploadReceipt(null), null)
})

test('formatTokens 用 k/M 缩写', () => {
  assert.equal(formatTokens(0), '0')
  assert.equal(formatTokens(999), '999')
  assert.equal(formatTokens(1500), '1.5k')
  assert.equal(formatTokens(1_000_000), '1M')
  assert.equal(formatTokens(2_350_000), '2.4M')
  assert.equal(formatTokens(undefined), '—')
})

test('randomUuid 产出 UUID v4 形状', () => {
  assert.match(randomUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})
