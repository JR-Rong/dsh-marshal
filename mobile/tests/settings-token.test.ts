import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveSettingsToken } from '../src/lib/settings-token.ts'

const config = { saved: 'phone-test-credential', typed: '', previousHub: 'https://hub.example', nextHub: 'https://hub.example' }

test('设置页留空时仅向原调度中心使用保存的凭据', () => {
  assert.deepEqual(resolveSettingsToken(config), { ok: true, token: config.saved })
  assert.equal(resolveSettingsToken({ ...config, saved: '' }).ok, false)
  for (const nextHub of ['https://other.example', 'https://hub.example:8443']) {
    assert.equal(resolveSettingsToken({ ...config, nextHub, typed: ' ' }).ok, false)
    const typed = 'replacement-test-credential'
    assert.deepEqual(resolveSettingsToken({ ...config, nextHub, typed }), { ok: true, token: typed })
  }
})
