import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAgentsHttpClient } from '../lib/src/groups/agent-tools.js';

test('createAgentsHttpClient uses directService in-process without loopback HTTP', async () => {
    let fetchCalled = false;
    const team = { id: 'team-1', name: 'marshal-agent:丞相-abc', members: [{ id: 'mem-1', name: '丞相', model: 'deepseek-account/deepseek-flash' }] };
    const directService = {
        async stateView() { return { teams: [team], runs: [], workspaces: [{ id: 'ws-1', path: '/tmp/ws' }], presets: [], models: [] }; },
        saveTeam(draft) { return { ...team, ...draft }; },
        deleteTeam() {},
        saveMember(_tid, m) { return { ...team, members: [{ ...m, id: m.id || 'mem-2' }] }; },
        deleteMember() { return { ...team, members: [] }; },
        async run(body) { return { sessionId: 'sess-direct-1', teamId: body.teamId, memberId: body.memberId }; },
    };
    const client = createAgentsHttpClient({
        directService: () => directService,
        baseUrl: 'http://127.0.0.1:1',
        fetchImpl: async () => { fetchCalled = true; throw new Error('should not call HTTP'); },
    });
    const list = await client.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].name, '丞相');
    const run = await client.chat('mem-1');
    assert.equal(run.sessionId, 'sess-direct-1');
    assert.equal(fetchCalled, false);
});

test('DSH 0.3.0-rc.2 compatibility guards are present in client and host bundles', () => {
    const clientBundle = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8');
    assert.match(clientBundle, /nav>div:has\(\[data-dsh-panel-entry="agents"\]\)/, 'hides DSH 0.3.0-rc.2 panelEntry wrapper for agents');
    assert.match(clientBundle, /nav>div:has\(\[data-dsh-panel-entry="task-board"\]\)/, 'hides DSH 0.3.0-rc.2 panelEntry wrapper for task-board');
    assert.match(clientBundle, /marshal\/agents\//, 'client falls back to /marshal/agents/* when /dsh-agents/api/* returns 403');
    assert.match(clientBundle, /overviewAgents\.filter\(agent => agent\.resident !== false\)/, 'sidebar falls back to overview.agents.items when library fails');
    const agentsHost = readFileSync(new URL('../lib/src/dsh-agents/index.js', import.meta.url), 'utf8');
    assert.match(agentsHost, /dsh-desktop-session=/, 'bundled dsh-agents accepts DSH 0.3.0-rc.2 desktop session cookie');
    const tbHost = readFileSync(new URL('../lib/src/task-board/index.js', import.meta.url), 'utf8');
    assert.match(tbHost, /dsh-desktop-session=/, 'bundled task-board accepts DSH 0.3.0-rc.2 desktop session cookie');
    const mountHost = readFileSync(new URL('../lib/src/groups/mount.js', import.meta.url), 'utf8');
    assert.match(mountHost, /admittedPeers\.set\(req, peer\)/, 'mount.js records dsh-host-webserver admitted peer');
    assert.match(mountHost, /domain\('GET', 'agents\/state'/, 'mount.js exposes authenticated /marshal/agents/state');
});
