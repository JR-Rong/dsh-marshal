import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function office(fetchJson) {
    const api = { fetchJson, crypto, mvSessionId: row => row?.sessionId };
    runInNewContext(readFileSync(new URL('../client/src/57-office.js', import.meta.url), 'utf8'), api);
    return api;
}

test('office preserves separate identities for same-name agents and excludes repeated agent keys', () => {
    const lead = { name: '同名', agentKey: 'a/1', isPrimary: true, managedRunningCount: 2 };
    const other = { name: '同名', agentKey: 'b/1', status: 'idle' };
    const data = { directory: { overview: { agents: { items: [other, lead, other] } } } };
    const { mvOfficeTeam } = office();
    const team = mvOfficeTeam(data);
    assert.equal(team.length, 2);
    assert.equal(team[0].agent, lead);
    assert.equal(team[0].mode, 'work');
    assert.equal(team[1].agent, other);
    assert.equal(team[1].mode, 'idle');
    assert.ok(mvOfficeTeam({ ...data, error: 'offline' }).every(row => row.mode === 'away'));
});

test('office sends one prompt to the direct session verified by the owner endpoint', async () => {
    const calls = [];
    const { mvOfficeAssign } = office(async (path, args) => {
        calls.push({ path, args });
        return calls.length === 1 ? { agentKey: 'a/1', mainSession: { sessionId: 'resident' } } : { ok: true, status: 'accepted' };
    });
    await mvOfficeAssign('a/1', ' test ', new AbortController().signal);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].path, 'marshal/agents/direct-open');
    assert.equal(calls[0].args.agentKey, 'a/1');
    assert.equal(calls[1].path, 'marshal/agents/direct-session/prompt');
    assert.equal(calls[1].args.sessionId, 'resident');
    assert.equal(calls[1].args.text, 'test');
    assert.ok(calls[1].args.requestId);
});

test('office rejects mismatched, absent, busy or cancelled direct targets before sending', async () => {
    for (const response of [{ agentKey: 'b/1', mainSession: { sessionId: 'other' } }, { agentKey: 'a/1' },
        { agentKey: 'a/1', mainSession: { sessionId: 'busy', running: true } },
        { agentKey: 'a/1', mainSession: { sessionId: 'abort' } }]) {
        const controller = new AbortController();
        const calls = [];
        const { mvOfficeAssign } = office(async path => {
            calls.push(path);
            if (response.mainSession?.sessionId === 'abort') controller.abort();
            return response;
        });
        await assert.rejects(mvOfficeAssign('a/1', 'hello', controller.signal));
        assert.deepEqual(calls, ['marshal/agents/direct-open']);
    }
});

test('resident running markers never override the live session snapshot', () => {
    const items = ['idle', 'work', 'unknown'].map(key => ({ agentKey: key, status: 'running', directSessionId: key }));
    const data = { directory: { overview: { agents: { items } } } };
    const snapshot = { phase: 'ready', ids: ['idle', 'work'], byId: {
        idle: { running: false }, work: { running: true }, unknown: { running: true },
    } };
    const team = office().mvOfficeTeam(data, snapshot);
    assert.equal(team[0].mode, 'idle');
    assert.equal(team[1].mode, 'work');
    assert.equal(team[2].mode, 'away');
});

test('the office only expands to more columns when the team and viewport can use them', () => {
    const { mvOfficeColumns } = office();
    assert.equal(mvOfficeColumns(390, 460, 10), 3);
    assert.equal(mvOfficeColumns(760, 620, 10), 4);
    assert.equal(mvOfficeColumns(1600, 930, 10), 5);
    assert.equal(mvOfficeColumns(1600, 930, 4), 3);
    assert.equal(mvOfficeColumns(680, 830, 12), 3);
});
