import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createAgentsHttpClient } from '../lib/src/groups/agent-tools.js';
import { createAgentMemoryService } from '../lib/src/memory/agent-memory.js';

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

test('embedded dsh-agents and task-board import cleanly without @deepseek-ai/* in local node_modules and share same-PID ledger lock', async () => {
    const agentsMod = await import('../lib/src/dsh-agents/index.js');
    const tbMod = await import('../lib/src/task-board/index.js');
    assert.equal(typeof agentsMod.createMarshalAgentsService, 'function');
    assert.equal(typeof tbMod.apply, 'function');

    const dir = mkdtempSync(join(tmpdir(), 'marshal-rc2-ledger-'));
    try {
        const ledgerPath = join(dir, 'ledger.json');
        const lockPath = join(dir, 'ledger.json.lock');
        writeFileSync(ledgerPath, JSON.stringify({
            schemaVersion: 1,
            revision: 3,
            teams: [{ id: 't-1', name: 'marshal-agent:丞相-1', createdAt: 100, updatedAt: 100, members: [{ id: 'm-1', teamId: 't-1', name: '丞相', createdAt: 100, updatedAt: 100 }] }],
            runs: [{ id: 'r-1', teamId: 't-1', memberId: 'm-1', sessionId: 'session-hist-1', createdAt: 200, status: 'running' }],
        }, null, 2));
        // Simulate @linxin666/dsh-agents holding ledger.json.lock in the SAME host PID
        writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'primary-plugin-token', startedAt: Date.now() }));

        const svc = agentsMod.createMarshalAgentsService({}, { allowHeadless: true, dir, pid: process.pid });
        assert.ok(svc, 'createMarshalAgentsService succeeds when same PID holds ledger.json.lock');
        const view1 = await svc.stateView();
        assert.equal(view1.teams.length, 1);
        assert.equal(view1.teams[0].members[0].name, '丞相');
        assert.equal(view1.runs.length, 1);
        assert.equal(view1.runs[0].sessionId, 'session-hist-1');

        // External in-process update to ledger.json is immediately visible on next stateView()
        writeFileSync(ledgerPath, JSON.stringify({
            schemaVersion: 1,
            revision: 4,
            teams: view1.teams,
            runs: [
                { id: 'r-2', teamId: 't-1', memberId: 'm-1', sessionId: 'session-hist-2', createdAt: 300, status: 'running' },
                ...view1.runs,
            ],
        }, null, 2));
        const view2 = await svc.stateView();
        assert.equal(view2.runs.length, 2);
        assert.equal(view2.runs[0].sessionId, 'session-hist-2');

        svc.dispose();
        assert.equal(existsSync(lockPath), true, 'sharedInProcess dispose does not delete primary plugin lock file');
        assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, 'primary-plugin-token');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('marshalNative createSessionBridge retains conversation facet with connection:false on DSH 0.3.0-rc.2', () => {
    const nativeSrc = readFileSync(new URL('../client/native.js', import.meta.url), 'utf8');
    const { createSessionBridge } = runInNewContext(nativeSrc + '\nmarshalNative()', { crypto, setTimeout, clearTimeout });
    const known = new Set();
    let retainCalls = [];
    let scopeReleased = 0;
    let convReleased = 0;
    const fakeSession = {
        openState: 'closed',
        remote: {},
        installWindow() {},
        handleRunning() {},
        handleBlank() {},
        getSnapshot() { return {}; },
        beginSubmission() { return {}; },
    };
    const ctx = {
        sessions: {
            binding() { return undefined; },
            retainAgentScope(id) {
                known.add(id);
                return { sessionId: id, binding: { sessionId: id, session: fakeSession }, release() { scopeReleased += 1; } };
            },
            retain(id, opts) {
                assert.ok(known.has(id), 'materialized before retain');
                retainCalls.push({ id, opts });
                return { sessionId: id, binding: { sessionId: id, session: fakeSession }, release() { convReleased += 1; } };
            },
        },
    };
    const bridge = createSessionBridge(ctx, { deviceId: 'dev', agent: 'dsh', sessionId: 's-1' }, async () => ({ ok: true, status: 'accepted' }));
    assert.equal(retainCalls.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(retainCalls[0].opts)), { source: 'marshalBridge', facets: { conversation: true }, connection: false });
    assert.equal(scopeReleased, 1);
    assert.equal(convReleased, 0);
    bridge.dispose();
    assert.equal(convReleased, 1);
});

test('agentMemoryService.readPhone delegates to listScope asynchronously when Mnemon is enabled for an agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'marshal-rc2-phone-mem-'));
    try {
        const ledger = { teams: [{ id: 'team-a', name: 'marshal-agent:丞相-1', members: [{ id: 'agent-a', name: '丞相' }] }] };
        const svc = createAgentMemoryService({
            root: dir,
            ledger,
            mnemonPilot: { agentId: '*', executable: '/nonexistent/mnemon' },
        });
        svc.listScope = async ({ scope, ownerId }) => {
            if (scope === 'agent' && ownerId === 'agent-a') {
                return [{ id: 'mnemon-1', scope: 'agent', ownerId: 'agent-a', title: '奏折纪要', content: 'Mnemon 私有记忆正文', kind: 'decision', clarity: 'vivid', importance: 0.9, pinned: false, tags: ['内阁'] }];
            }
            return [];
        };
        const out = await svc.readPhone({ allowContent: true, capBytes: 24000, includeScoped: true });
        const priv = out.entries.filter(e => e.layer === 'private');
        assert.equal(priv.length, 1);
        assert.equal(priv[0].agent, 'team-a/agent-a');
        assert.equal(priv[0].title, '奏折纪要');
        assert.match(priv[0].text, /Mnemon 私有记忆正文/);
        svc.store.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('DSH 0.3.0-rc.2 compatibility guards are present in client and host bundles', () => {
    const clientBundle = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8');
    assert.match(clientBundle, /nav>div:has\(\[data-dsh-panel-entry="agents"\]\)/, 'hides DSH 0.3.0-rc.2 panelEntry wrapper for agents');
    assert.match(clientBundle, /nav>div:has\(\[data-dsh-panel-entry="task-board"\]\)/, 'hides DSH 0.3.0-rc.2 panelEntry wrapper for task-board');
    assert.match(clientBundle, /marshal\/agents\//, 'client falls back to /marshal/agents/* when /dsh-agents/api/* returns 403');
    assert.match(clientBundle, /overviewAgents\.filter\(agent => agent\.resident !== false\)/, 'sidebar falls back to overview.agents.items when library fails');
    assert.match(clientBundle, /facets: \{ conversation: true \}/, 'client retains conversation facet for DSH 0.3.0-rc.2 BoundConversation history');
    assert.match(clientBundle, /onOpenMemory: id => goAgentMemory\(id, 'agent'\)/, 'routed direct chat view wires onOpenMemory button');
    const agentsHost = readFileSync(new URL('../lib/src/dsh-agents/index.js', import.meta.url), 'utf8');
    assert.match(agentsHost, /dsh-desktop-session=/, 'bundled dsh-agents accepts DSH 0.3.0-rc.2 desktop session cookie');
    assert.doesNotMatch(agentsHost, /from ["']@deepseek-ai\//, 'bundled dsh-agents has no bare @deepseek-ai/* ESM imports');
    const tbHost = readFileSync(new URL('../lib/src/task-board/index.js', import.meta.url), 'utf8');
    assert.match(tbHost, /dsh-desktop-session=/, 'bundled task-board accepts DSH 0.3.0-rc.2 desktop session cookie');
    assert.doesNotMatch(tbHost, /from ["']@deepseek-ai\//, 'bundled task-board has no bare @deepseek-ai/* ESM imports');
    assert.match(clientBundle, /marshal\/desktop\/overview/, 'loadAgentLibrary falls back to marshal/desktop/overview');
    assert.doesNotMatch(clientBundle, /['"]marshal\/overview['"]/, 'no stale marshal/overview fallback route remains');
    const mountHost = readFileSync(new URL('../lib/src/groups/mount.js', import.meta.url), 'utf8');
    assert.match(mountHost, /admittedPeers\.set\(req, peer\)/, 'mount.js records dsh-host-webserver admitted peer');
    assert.match(mountHost, /domain\('GET', 'agents\/state'/, 'mount.js exposes authenticated /marshal/agents/state');
});

test('mountGroups GET /marshal/agents/state returns 200 with teams and workspaces without typertGateway or when foreign PID holds lock', async () => {
    const { mountGroups } = await import('../lib/src/groups/mount.js');
    const { createMarshalEventBus } = await import('../lib/src/groups/event-bus.js');
    const root = mkdtempSync(join(tmpdir(), 'marshal-agents-state-route-'));
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;
    const dispose = [];
    try {
        const agentsDir = join(root, 'dsh-agents');
        const storagesDir = join(root, 'storages');
        const { mkdirSync } = await import('node:fs');
        mkdirSync(agentsDir, { recursive: true });
        mkdirSync(storagesDir, { recursive: true });
        writeFileSync(join(agentsDir, 'ledger.json'), JSON.stringify({
            schemaVersion: 1,
            revision: 1,
            teams: [{ id: 'team-cx', name: 'marshal-agent:丞相-1', workspaceId: 'ws-marshal', createdAt: 1, updatedAt: 1, members: [{ id: 'agent-cx', teamId: 'team-cx', name: '丞相', createdAt: 1, updatedAt: 1 }] }],
            runs: [{ id: 'run-cx', teamId: 'team-cx', memberId: 'agent-cx', sessionId: 'sess-cx', createdAt: 2, status: 'running' }],
        }, null, 2));
        writeFileSync(join(storagesDir, 'workspace.json'), JSON.stringify({
            workspaces: [{ id: 'ws-marshal', title: 'dsh-marshal', path: '/Volumes/SystemDisk/Workspace/dsh-marshal' }],
        }, null, 2));

        const routes = new Map();
        const origin = 'http://127.0.0.1:50377';
        const effect = fn => dispose.push(fn());
        const ctx = {
            effect,
            inject([name], register) {
                if (name === 'webServer') {
                    register({ effect, webServer: { getOrigin: () => origin, register(r) { routes.set(r.path, r); return () => routes.delete(r.path); } } });
                }
            },
            get(name) {
                if (name === 'workspaceRegistry') {
                    return { list: () => [{ id: 'ws-marshal', title: 'dsh-marshal', path: '/Volumes/SystemDisk/Workspace/dsh-marshal' }] };
                }
                return undefined;
            },
            sessionController: {
                async list() { return { items: [] }; },
            },
        };
        const request = async (method, url, headers = {}) => {
            const req = { method, url, headers: { host: '127.0.0.1:50377', origin: 'dsh-app://app', ...headers }, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() {} };
            const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h); }, end(c) { this.body = JSON.parse(c); } };
            await routes.get(url.split('?')[0]).handler(req, res, { kind: 'desktop-shell' });
            return res;
        };

        mountGroups(ctx, { deviceId: 'host', agents: ['dsh'], groupsRoot: root, memoryRoot: join(root, 'memory') }, { eventBus: createMarshalEventBus() });
        const authRes = await request('POST', '/marshal/memory/session', { 'x-marshal-memory': '1', 'x-marshal-desktop': '1' });
        assert.equal(authRes.status, 200);
        const headers = { 'x-marshal-desktop': '1', 'x-marshal-session': authRes.body.sessionToken };

        const res1 = await request('GET', '/marshal/agents/state', headers);
        assert.equal(res1.status, 200);
        assert.equal(res1.body.teams.length, 1);
        assert.equal(res1.body.teams[0].members[0].name, '丞相');
        assert.ok(res1.body.workspaces.some(w => w.id === 'ws-marshal'));

        for (const fn of dispose.splice(0).reverse()) fn?.();
        routes.clear();

        // Simulate a live foreign PID holding ledger.json.lock -> read-only fallback still serves 200
        const foreignPid = process.ppid && process.ppid !== process.pid ? process.ppid : 1;
        writeFileSync(join(agentsDir, 'ledger.json.lock'), JSON.stringify({ pid: foreignPid, token: 'foreign', startedAt: Date.now() }));
        mountGroups(ctx, { deviceId: 'host', agents: ['dsh'], groupsRoot: root, memoryRoot: join(root, 'memory') }, { eventBus: createMarshalEventBus() });
        const authRes2 = await request('POST', '/marshal/memory/session', { 'x-marshal-memory': '1', 'x-marshal-desktop': '1' });
        const res2 = await request('GET', '/marshal/agents/state', { 'x-marshal-desktop': '1', 'x-marshal-session': authRes2.body.sessionToken });
        assert.equal(res2.status, 200);
        assert.equal(res2.body.teams.length, 1);
        assert.ok(res2.body.workspaces.some(w => w.id === 'ws-marshal'));
    } finally {
        for (const fn of dispose.splice(0).reverse()) fn?.();
        if (savedHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = savedHome;
        rmSync(root, { recursive: true, force: true });
    }
});
