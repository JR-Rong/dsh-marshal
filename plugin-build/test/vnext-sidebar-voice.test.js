import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../client/' + file, import.meta.url), 'utf8');
const bundle = read('index.js');
const flush = () => new Promise(resolve => setImmediate(resolve));
const agent = { agentKey: 'host/squad/coder', teamId: 'squad', agentId: 'coder', name: '主智能体', sessionId: 'recent-ticket', status: 'active' };
const newerAgent = { agentKey: 'host/squad-other/other', agentId: 'other', name: '后创建的智能体' };
const room = { id: 'room', workspaceId: 'ws', taskId: 'ticket', title: '测试工单' };

class Element {
    children = [];
    attrs = new Map();
    parentElement = null;
    get nextSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null; }
    setAttribute(key, value) { this.attrs.set(key, value); }
    appendChild(node) { this.insertBefore(node, null); }
    insertBefore(node, anchor) {
        node.remove();
        const index = anchor ? this.children.indexOf(anchor) : this.children.length;
        assert.notEqual(index, -1);
        this.children.splice(index, 0, node);
        node.parentElement = this;
    }
    remove() {
        if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
        this.parentElement = null;
    }
    contains(target) { return target === this || this.children.some(node => node.contains(target)); }
    find(match) {
        for (const child of this.children) {
            if (match(child)) return child;
            const nested = child.find(match);
            if (nested) return nested;
        }
        return null;
    }
    querySelector(selector) {
        const [, key, value] = /^\[([^=\]]+)(?:="([^"]+)")?\]$/.exec(selector);
        return this.find(node => value ? node.attrs.get(key) === value : node.attrs.has(key));
    }
}

function harness({ legacy = false, fetchOverride, openSession } = {}) {
    let loaded, api, now = 0, nextTimer = 0, writer, cancelled = 0, proposals = 2;
    const registrations = new Map(), timers = new Map(), effects = [], reactCleanups = [], selections = [];
    const clearedTimers = [];
    const storage = new Map(), requests = [], observers = [], listeners = new Set(), roomEvents = [];
    const body = new Element(), head = new Element();
    const events = () => {
        const target = new EventTarget();
        return {
            addEventListener(type, fn) {
                if (![...listeners].some(record => record.target === target && record.type === type && record.fn === fn)) {
                    listeners.add({ target, type, fn });
                }
                target.addEventListener(type, fn);
            },
            removeEventListener(type, fn) {
                for (const record of listeners) {
                    if (record.target === target && record.type === type && record.fn === fn) listeners.delete(record);
                }
                target.removeEventListener(type, fn);
            },
            dispatchEvent: event => target.dispatchEvent(event),
        };
    };
    const windowEvents = events();
    const document = {
        ...events(), visibilityState: 'visible',
        body, head, createElement: () => new Element(), baseURI: 'http://localhost/', cookie: 'marshal-memory-csrf=test',
        querySelector: selector => body.querySelector(selector),
        getElementById: id => head.find(node => node.id === id) ?? body.find(node => node.id === id),
    };
    const window = {
        ...windowEvents,
        location: new URL(document.baseURI), __ModuleLoader__: { load(definition) { loaded = definition; } },
        localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
        dispatchEvent(event) {
            if (event.type === 'marshal:room') roomEvents.push(event.detail);
            return windowEvents.dispatchEvent(event);
        },
        captureVnext: value => { api = value; },
    };
    const Fragment = Symbol('Fragment');
    const hooks = new Map();
    let frame, cursor, mounted;
    const React = {
        Fragment, Component: class {},
        createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? {
            children: children.length === 1 ? children[0] : children,
        } : {}) } }),
        useState(init) {
            const cell = frame[cursor++] ??= { value: typeof init === 'function' ? init() : init };
            const root = mounted;
            return [cell.value, value => { cell.value = value; root?.invalidate(); }];
        },
        useRef(init) { return frame[cursor++] ??= { current: init }; },
        useCallback(fn, deps) {
            const old = frame[cursor];
            if (deps && old?.deps?.length === deps.length && deps.every((v, i) => old.deps[i] === v)) { cursor++; return old.fn; }
            frame[cursor++] = { deps, fn };
            return fn;
        },
        useEffect(setup, deps) {
            const old = frame[cursor];
            if (deps && old?.deps?.length === deps.length && deps.every((value, i) => old.deps[i] === value)) {
                cursor++;
                return;
            }
            old?.off?.();
            const cell = frame[cursor++] = { deps, off: setup() };
            reactCleanups.push(() => { cell.off?.(); cell.off = null; });
        },
        useSyncExternalStore(subscribe, get) {
            const root = mounted;
            const value = get();
            if (!root) return value;
            const cell = frame[cursor++] ??= {};
            cell.value = value;
            cell.get = get;
            if (cell.subscribe !== subscribe) {
                cell.off?.();
                cell.subscribe = subscribe;
                cell.off = subscribe(() => {
                    if (!Object.is(cell.value, cell.get())) root.invalidate();
                });
                reactCleanups.push(() => { cell.off?.(); cell.off = null; });
                if (!Object.is(value, get())) root.invalidate();
            }
            return value;
        },
    };
    const cases = {
        '/marshal/desktop/overview': () => ({ host: { deviceId: 'host' }, agents: { items: [newerAgent, agent] }, memory: { pendingProposalCount: proposals } }),
        '/marshal/incidents/summary': () => ({ totalCount: 4, items: [
            { kind: 'failed', targetId: 'ticket' }, { kind: 'tool-anomaly', targetId: 'ticket' },
            { kind: 'memory-proposal', targetId: 'proposal' },
        ] }),
        '/dsh-agents/api/state': () => ({ teams: [
            { id: 'not-marshal', name: '其他', members: [{ id: 'other' }] },
            { id: 'squad-other', name: 'marshal-agent:other', members: [{ id: 'other', createdAt: 2 }] },
            { id: 'squad', name: 'marshal-agent:coder', members: [{ id: 'coder', model: 'deepseek-pro', createdAt: 1 }] },
        ] }),
        '/marshal/task-rooms/workspaces': () => ({ workspaces: [{ id: 'ws' }, { id: 'pseudo', name: 'Agent · Coder' }] }),
        '/marshal/task-rooms/list': () => ({ rooms: [room] }),
        '/marshal/groups/state': () => ({ groups: [{ id: 'group', name: '本机群' }] }),
        '/marshal/cross-groups/state': () => ({ groups: [{ id: 'cross', name: '跨设备群' }] }),
        '/marshal/agent-tasks/create': () => ({ task: { id: 'saved-task' } }),
        '/marshal/agents/guidance-sync': () => ({ ok: true }),
    };
    const marker = '    return {\n      inject: [';
    assert.ok(bundle.includes(marker));
    runInNewContext(bundle.replace(marker, `    window.captureVnext({
      createVoiceCallProvider, createLocalVoiceSessionProvider, createLiveVoiceCallProvider, mvEncodePcm16Wav, mvIsIncompleteUtterance, mvPrependLeadInBuffer,
      MarshalVoiceCallOverlay, DeviceStatusDrawer, ensureMarshalVnextStyles, mvVoiceDuration, MarshalSidebarGroupRoom,
      MarshalAgentEmbeddedPane, createMarshalSidebarData, fetchJson,
    });\n${marker}`), {
        document, window, URL, URLSearchParams, AbortController, TextDecoder, TextEncoder, CustomEvent, atob, btoa, Blob, Response,
        performance: { now: () => now },
        setTimeout(fn, delay) { timers.set(++nextTimer, { fn, delay }); return nextTimer; },
        clearTimeout(id) { clearedTimers.push(id); timers.delete(id); },
        setInterval() { assert.fail('unexpected polling'); },
        MutationObserver: class {
            constructor(callback) { this.fire = records => { if (this.active) callback(records); }; observers.push(this); }
            observe(target, config) { this.active = true; this.config = config; assert.equal(target, body); }
            disconnect() { this.active = false; }
        },
        async fetch(url, init) {
            url = new URL(url);
            requests.push({ url, ...init });
            if (url.pathname === '/marshal/events') {
                const stream = new ReadableStream({ start(controller) { writer = controller; }, cancel() { cancelled++; } });
                return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
            }
            const result = fetchOverride?.(url, init);
            if (result) return result;
            assert.ok(cases[url.pathname], `unexpected endpoint ${url.pathname}`);
            return Response.json(cases[url.pathname]());
        },
    });
    const plugin = loaded.factory(name => { assert.equal(name, 'react'); return React; });
    const ctx = {
        slots: {
            inject(name, setup) {
                if (legacy && ['shell.overlay', 'sidebar.session.action'].includes(name)) throw Error('slot unavailable');
                return setup();
            },
            register(options, Component) {
                assert.ok(!registrations.has(options.name));
                registrations.set(options.name, { options, Component });
                return () => registrations.delete(options.name);
            },
        },
        effect(setup) { effects.push(setup()); },
        inject(names, setup) {
            if (names.join() === 'uiWorkspace' && openSession) {
                return { dispose: setup({ get: key => key === 'uiWorkspace' ? { openSession } : undefined }) };
            }
            if (legacy || !names.includes('layout')) return;
            assert.ok(names.length === 1 || names.join() === 'layout,slots,sessions,uiSession,uiConversation');
            return { dispose: setup({ get: key => key === 'layout' ? { selectPanel: id => selections.push(id) } : undefined }) };
        },
    };
    const render = (name, props) => registrations.get(name).Component(props ?? {});
    const expand = (node, stop = []) => {
        if (Array.isArray(node)) return node.map(item => expand(item, stop));
        if (!node || typeof node !== 'object') return node;
        if (node.$$typeof === Symbol.for('react.portal')) return { ...node, children: expand(node.children, stop) };
        if (typeof node.type === 'function') {
            if (stop.includes(node.type.name)) return node;
            const cells = mounted?.hooks ?? hooks;
            if (!cells.has(node.type)) cells.set(node.type, []);
            frame = cells.get(node.type);
            cursor = 0;
            return expand(node.type(node.props), stop);
        }
        return { ...node, props: { ...node.props, children: expand(node.props?.children, stop) } };
    };
    const mount = (name, props) => {
        let tree, queued = false, alive = true;
        const root = {
            hooks: new Map(),
            invalidate() {
                if (queued || !alive) return;
                queued = true;
                queueMicrotask(() => { queued = false; if (alive) commit(); });
            },
        };
        const commit = () => {
            mounted = root;
            try { tree = expand({ type: registrations.get(name).Component, props: props ?? {} }); }
            finally { mounted = undefined; }
        };
        commit();
        reactCleanups.push(() => { alive = false; root.hooks.clear(); });
        return () => tree;
    };
    return {
        ...api, plugin, ctx, window, document, requests, observers, registrations, listeners, timers, clearedTimers,
        body, storage, selections, roomEvents, render, expand, mount,
        setNow: value => { now = value; },
        newProposal: () => { proposals++; },
        stream: topic => writer.enqueue(new TextEncoder().encode(`event: ${topic}\ndata: {}\n\n`)),
        cancelled: () => cancelled,
        dispose: () => effects.splice(0).reverse().forEach(dispose => dispose()),
        unmountReact() {
            reactCleanups.splice(0).reverse().forEach(dispose => dispose());
            hooks.clear();
        },
        async fire(delay) {
            const next = [...timers].find(([, value]) => value.delay === delay);
            assert.ok(next, `missing timer ${delay}`);
            timers.delete(next[0]);
            next[1].fn();
            await flush();
        },
    };
}

function find(node, pred) {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) return node.map(child => find(child, pred)).find(Boolean);
    return pred(node) ? node : find(node.props?.children ?? node.children, pred);
}
function text(node) {
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    return node && typeof node === 'object' ? text(node.props?.children ?? node.children) : '';
}
const button = (tree, label) => find(tree, node => node.type === 'button' && (node.props['aria-label'] === label || text(node) === label));

test('Plan A binds the host slots, moves the Portal with its native anchor and refreshes via SSE', async t => {
    const host = harness();
    t.after(host.dispose);
    t.after(host.unmountReact);
    host.plugin.apply(host.ctx);
    assert.equal(host.registrations.get('sidebar.panellist').options.label(), '调度官');
    assert.equal(host.registrations.get('sidebar.panellist').options.id, 'dsh-marshal');
    assert.ok(host.registrations.has('sidebar.session.action'));
    assert.ok(host.document.getElementById('marshal-vnext-styles'));
    assert.equal(host.document.getElementById('marshal-sidebar-sections-portal'), null);

    const scroll = new Element(), wrapper = new Element(), workspaces = new Element(), outside = new Element();
    outside.setAttribute('data-slot', 'sidebar.workspaces');
    workspaces.setAttribute('data-slot', 'sidebar.workspaces');
    scroll.setAttribute('data-sidebar-scrollport', '');
    host.body.appendChild(outside);
    host.body.appendChild(scroll);
    scroll.appendChild(wrapper);
    wrapper.appendChild(workspaces);
    const [observer] = host.observers;
    observer.fire([{ target: host.body }]);
    const target = host.document.getElementById('marshal-sidebar-sections-portal');
    assert.equal(target.nextSibling, workspaces);
    assert.equal(target.parentElement, wrapper);
    scroll.attrs.delete('data-sidebar-scrollport');
    observer.fire([{ target: scroll }]);
    assert.equal(target.parentElement, null);
    scroll.setAttribute('data-sidebar-scrollport', '');
    observer.fire([{ target: scroll }]);
    assert.equal(target.nextSibling, workspaces);

    await flush();
    assert.equal(host.requests.filter(req => req.url.pathname.endsWith('/list')).length, 1);
    assert.equal(host.requests.find(req => req.url.pathname.endsWith('/list')).url.searchParams.get('workspaceId'), 'ws');
    const entry = () => host.expand(host.render('sidebar.panellist'));
    assert.equal(text(entry()), '3', 'two incident records for one ticket plus two memory proposals');
    assert.ok(find(entry(), node => node.type === 'svg'));
    assert.equal(find(entry(), node => node.type === 'button'), undefined, 'the host already owns the button');
    let stopped = false;
    entry().props.onClick({ stopPropagation() { stopped = true; } });
    assert.ok(stopped);
    assert.equal(host.selections.at(-1), 'dsh-marshal');
    host.newProposal();
    host.stream('memory.changed');
    await flush();
    await host.fire(100);
    assert.equal(text(entry()), '4');
    assert.equal(host.timers.size, 0, 'refresh does not schedule another data read');

    const overlay = () => host.expand(host.render('shell.overlay'));
    const portal = find(overlay(), node => node.$$typeof === Symbol.for('react.portal'));
    assert.equal(portal.containerInfo, target);
    assert.ok(find(portal, node => node.props?.['aria-label'] === '有待处理异常'));
    const sections = portal.children;
    const heading = find(sections, node => node.props?.['aria-controls'] === 'mv-sidebar-groups');
    assert.equal(heading.props['aria-expanded'], true);
    heading.props.onClick();
    assert.equal(JSON.parse(host.storage.get('marshal.sidebar.sections.vnext')).groups, true);
    assert.equal(find(overlay(), node => node.props?.id === 'mv-sidebar-groups').props.hidden, true);

    button(sections, '测试工单').props.onClick();
    assert.equal(host.roomEvents.at(-1).kind, 'taskRooms');
    const routed = stop => host.expand(host.render('main'), ['MarshalErrorBoundary', stop]);
    const boardRoom = find(routed('MarshalTicketRoomView'), node => node.type?.name === 'MarshalTicketRoomView');
    assert.equal(boardRoom.props.task.taskRoom.id, room.id);
    button(sections, '本机群').props.onClick();
    assert.equal(host.roomEvents.at(-1).item.id, 'group');
    assert.ok(find(routed('MarshalSidebarGroupRoom'), node => node.type?.name === 'MarshalSidebarGroupRoom'));
    button(sections, '跨设备群').props.onClick();
    assert.equal(host.roomEvents.at(-1).kind, 'cross');
    button(sections, '主智能体').props.onClick();
    assert.equal(find(routed('AgentDirectChatsView'), node => node.type?.name === 'AgentDirectChatsView').props.initialAgentId, 'coder');

    const session = wide => host.expand(host.render('sidebar.session.action', {
        wide, children: host.render('sidebar.panellist'),
    }));
    assert.match(text(session(true)), /主智能体.*deepseek-pro/);
    assert.doesNotMatch(text(session(false)), /deepseek-pro/);
    assert.ok(find(session(false), node => node.props?.className === 'mv-entry'), 'native children are retained');
    button(session(false), '语音通话 · 主智能体').props.onClick();
    assert.ok(button(session(false), '正在连接 · 主智能体'));
    assert.match(text(overlay()), /本地笔记模式，不录音。.*SenseVoice/);
    const capsule = find(overlay(), node => node.props?.className?.includes('mv-capsule'));
    capsule.props.onClick();
    assert.equal(find(overlay(), node => node.props?.['aria-label'] === '语音小会话'), undefined);
    button(session(false), '正在连接 · 主智能体').props.onClick();
    assert.ok(find(overlay(), node => node.props?.['aria-label'] === '语音小会话'));
    button(overlay(), '取消连接').props.onClick();
    assert.match(text(overlay()), /已取消语音连接/);
    assert.equal(find(overlay(), node => node.props?.['aria-label'] === '语音纪要'), undefined);
    button(session(false), '语音通话 · 主智能体').props.onClick();
    await flush();
    assert.ok(button(session(false), '通话中 · 主智能体'));
    host.unmountReact();
    assert.equal(button(session(false), '通话中 · 主智能体'), undefined);
    overlay();
    assert.ok(button(session(false), '语音通话 · 主智能体'), 'remount creates a fresh provider');

    const sse = host.requests.find(req => req.url.pathname === '/marshal/events');
    assert.equal(sse.signal.aborted, false);
    host.stream('tasks.changed');
    await flush();
    assert.ok(host.timers.size > 0);
    host.unmountReact();
    host.dispose();
    await flush();
    assert.ok(sse.signal.aborted);
    assert.equal(host.cancelled(), 1);
    assert.equal(host.listeners.size, 0);
    assert.equal(host.timers.size, 0);
    assert.equal(host.registrations.size, 0);
    assert.equal(observer.active, false);
    assert.equal(host.document.getElementById('marshal-vnext-styles'), null);
    assert.equal(host.document.getElementById('marshal-consolidated-rows'), null);
    assert.equal(target.parentElement, null);
    assert.equal(workspaces.parentElement, wrapper);
});

test('pending cross-groups do not block core UI or member writes; browser refresh listeners are cleaned up', async t => {
    const name = '刚新增的智能体';
    const team = { id: 'squad', name: 'marshal-agent:coder', members: [] };
    const member = { name, model: 'deepseek-pro' };
    const opened = [];
    const never = new Promise(() => {});
    const host = harness({ openSession: id => { opened.push(id); }, fetchOverride(url, init) {
        if (['/marshal/cross-groups/state', '/marshal/task-rooms/workspaces'].includes(url.pathname)) return never;
        if (url.pathname === '/marshal/agent-direct-sessions') {
            return Response.json({ mainSession: { sessionId: 'new-agent-direct' } });
        }
        if (url.pathname === '/dsh-agents/api/member') {
            const body = JSON.parse(init.body);
            if (!body.member?.name) return Response.json({ ok: false, code: 'invalid-member' }, { status: 400 });
            assert.deepEqual(body, { teamId: team.id, member });
            team.members.push({ ...body.member, id: 'coder', createdAt: 1 });
            return Response.json({ team });
        }
        if (url.pathname === '/dsh-agents/api/state') {
            return Response.json({ teams: [team] });
        }
        if (url.pathname === '/marshal/desktop/overview') {
            return Response.json({ host: { deviceId: 'host' }, agents: { items: team.members.length ? [agent] : [] },
                memory: { pendingProposalCount: team.members.length ? 2 : 0 } });
        }
    } });
    t.after(() => { host.unmountReact(); host.dispose(); });
    const scroll = new Element(), anchor = new Element();
    scroll.setAttribute('data-sidebar-scrollport', '');
    anchor.setAttribute('data-slot', 'sidebar.workspaces');
    scroll.appendChild(anchor);
    host.body.appendChild(scroll);
    host.plugin.apply(host.ctx);
    await flush();

    const sidebar = host.mount('sidebar.session.action', { wide: true });
    const overlay = host.mount('shell.overlay');
    const entry = host.mount('sidebar.panellist');
    const card = () => find(sidebar(), node => node.props?.['aria-label'] === '主智能体');
    const list = () => find(overlay(), node => node.props?.id === 'mv-sidebar-agents');
    assert.equal(anchor.parentElement.children[0].id, 'marshal-sidebar-sections-portal');
    const reads = () => host.requests.filter(req => req.url.pathname === '/marshal/desktop/overview').length;
    const crossReads = () => host.requests.filter(req => req.url.pathname === '/marshal/cross-groups/state');
    const initial = reads();
    assert.equal(crossReads().length, 1);
    assert.equal(crossReads()[0].signal.aborted, false);
    assert.equal(text(entry()), '1');
    assert.equal(card(), undefined);
    assert.match(text(list()), /暂无智能体/);
    await host.fetchJson('dsh-agents/api/state');
    await assert.rejects(host.fetchJson('dsh-agents/api/member', {}), { code: 'invalid-member' });
    await flush();
    assert.equal(reads(), initial, 'GETs and failed writes do not invalidate the sidebar');
    await host.fetchJson('dsh-agents/api/member', { teamId: team.id, member });
    await flush();
    assert.equal(reads(), initial + 1);
    assert.ok(text(card()).includes(name));
    assert.ok(text(card()).includes('deepseek-pro'));
    assert.ok(button(list(), name));
    assert.equal(text(entry()), '3');
    const status = find(card(), node => node.props?.['aria-label'] === '智能体运行中');
    assert.equal(status.props.className, 'mv-online');
    assert.equal(status.props.title, '智能体运行中');
    const direct = button(card(), '1:1 直连 · ' + name), voice = button(card(), '语音通话 · ' + name);
    assert.ok(direct && !direct.props.disabled);
    assert.ok(voice && !voice.props.disabled);
    assert.equal(crossReads().length, 2);
    assert.ok(crossReads()[0].signal.aborted, 'new epoch cancels the previous cross read');
    assert.equal(crossReads()[1].signal.aborted, false, 'UI updated before the cross read timed out');
    await direct.props.onClick();
    assert.deepEqual(opened, ['new-agent-direct']);
    voice.props.onClick();
    await flush();
    assert.ok(button(sidebar(), '通话中 · ' + name));

    host.window.dispatchEvent(new CustomEvent('focus'));
    await flush();
    assert.equal(reads(), initial + 2);
    host.document.visibilityState = 'hidden';
    host.document.dispatchEvent(new CustomEvent('visibilitychange'));
    await flush();
    assert.equal(reads(), initial + 2);
    host.document.visibilityState = 'visible';
    host.document.dispatchEvent(new CustomEvent('visibilitychange'));
    await flush();
    assert.equal(reads(), initial + 3);

    host.unmountReact();
    host.dispose();
    assert.equal(host.listeners.size, 0);
    host.window.dispatchEvent(new CustomEvent('marshal:agents-changed'));
    host.window.dispatchEvent(new CustomEvent('focus'));
    host.document.dispatchEvent(new CustomEvent('visibilitychange'));
    await flush();
    assert.equal(reads(), initial + 3);
    assert.ok(crossReads().every(req => req.signal.aborted));
    assert.ok(host.requests.filter(req => req.url.pathname === '/marshal/task-rooms/workspaces').every(req => req.signal.aborted));
    assert.equal(host.timers.size, 0);
});

test('sidebar merges independent batches, ignores stale results and releases the cross timeout', async t => {
    let resolveCore, resolveRooms, resolveGroups, resolveLatestGroups;
    const calls = new Map();
    const never = new Promise(() => {});
    const host = harness({ fetchOverride(url) {
        const attempt = (calls.get(url.pathname) ?? 0) + 1;
        calls.set(url.pathname, attempt);
        switch (url.pathname) {
            case '/marshal/desktop/overview':
                if (attempt === 1) return new Promise(resolve => { resolveCore = resolve; });
                break;
            case '/marshal/task-rooms/workspaces':
                if (attempt === 1) return new Promise(resolve => { resolveRooms = resolve; });
                break;
            case '/marshal/groups/state':
                if (attempt === 1) return new Promise(resolve => { resolveGroups = resolve; });
                if (attempt === 2) return new Promise(resolve => { resolveLatestGroups = resolve; });
                return never;
            case '/marshal/cross-groups/state':
                if (attempt < 3) return never;
                break;
        }
    } });
    const store = host.createMarshalSidebarData();
    t.after(store.dispose);
    const coreReads = () => calls.get('/marshal/desktop/overview');
    await flush();
    assert.equal(store.getSnapshot().loading, true);
    host.window.dispatchEvent(new CustomEvent('focus'));
    host.window.dispatchEvent(new CustomEvent('focus'));
    await flush();
    assert.equal(coreReads(), 1, 'invalidations while core is pending are coalesced');
    resolveCore(Response.json({ memory: { pendingProposalCount: 1 } }));
    await flush();
    assert.equal(coreReads(), 2, 'core settlement releases the trailing refresh');
    assert.equal(store.getSnapshot().loading, false);
    assert.equal(store.getSnapshot().count, 3);
    assert.equal(store.getSnapshot().rooms[0].id, room.id, 'rooms publish before either group list');
    assert.equal(store.getSnapshot().rooms[0].incident, true);
    resolveLatestGroups(Response.json({ groups: [{ id: 'fresh' }] }));
    await flush();
    assert.equal(store.getSnapshot().groups[0].id, 'fresh');
    const current = store.getSnapshot();
    resolveRooms(Response.json({ workspaces: [] }));
    resolveGroups(Response.json({ groups: [{ id: 'stale' }] }));
    await flush();
    assert.equal(store.getSnapshot(), current, 'late prior-epoch rooms and groups cannot overwrite the new snapshot');

    const [[timer, { delay }]] = host.timers;
    assert.equal(host.timers.size, 1);
    assert.equal(delay, 5000);
    await host.fire(delay);
    const crossReads = () => host.requests.filter(req => req.url.pathname === '/marshal/cross-groups/state');
    assert.ok(crossReads()[1].signal.aborted);
    assert.ok(host.clearedTimers.includes(timer), 'the timeout is cleared in finally even when fetch stays pending');
    assert.equal(host.timers.size, 0);
    assert.deepEqual({ ...store.getSnapshot() }, { ...current, incomplete: true });

    host.window.dispatchEvent(new CustomEvent('focus'));
    await flush();
    assert.equal(coreReads(), 3, 'timeout does not block the next refresh');
    assert.equal(store.getSnapshot().incomplete, false);
    assert.deepEqual(Array.from(store.getSnapshot().groups, group => [group.id, group.kind]), [
        ['fresh', 'groups'], ['cross', 'cross'],
    ], 'cross success merges with the previous local list while its replacement is pending');
    assert.equal(host.timers.size, 0);
});

test('primary agent status uses overview and direct errors with matching accessible labels', async t => {
    let current = agent;
    const host = harness({ fetchOverride(url) {
        if (url.pathname === '/marshal/desktop/overview') {
            return Response.json({ host: { deviceId: 'host' }, agents: { items: [current] } });
        }
        if (url.pathname === '/marshal/agent-direct-sessions') return Response.json({ mainSession: {} });
    } });
    t.after(host.dispose);
    host.plugin.apply(host.ctx);
    const render = () => host.expand(host.render('sidebar.session.action', { wide: true }));
    const check = (className, label) => {
        const dot = find(render(), node => node.props?.role === 'img' && node.props?.className === className);
        assert.ok(dot, `${label} should use ${className}`);
        assert.equal(dot.props['aria-label'], label);
        assert.equal(dot.props.title, label);
        assert.equal(dot.props.children.type, 'svg');
    };
    for (const [status, sessionId, color, label] of [
        ['running', undefined, 'mv-online', '智能体运行中'],
        ['idle', 'existing', 'mv-online', '已建立会话'],
        [undefined, undefined, 'mv-muted', '智能体未激活'],
        ['failed', 'existing', 'mv-danger', '智能体运行异常'],
        ['active', 'existing', 'mv-online', '智能体运行中'],
    ]) {
        current = { ...agent, status, sessionId };
        host.window.dispatchEvent(new CustomEvent('focus'));
        await flush();
        check(color, label);
    }
    await button(render(), '1:1 直连 · 主智能体').props.onClick();
    check('mv-danger', '直连异常：暂无 1:1 直连会话。');
});

// DSH 0.2.2-rc.5 renderer smoke (DevTools Console, after loading this
// bundle with the desktop sidebar visible; the native React tree owns the Portal):
// (() => {
//   const check = (ok, message) => { if (!ok) throw Error(message); };
//   check(typeof window.ReactDOM?.createPortal !== 'function', 'not testing the fallback');
//   const root = document.querySelector('#marshal-sidebar-sections-portal');
//   const anchor = document.querySelector('[data-sidebar-scrollport] [data-slot="sidebar.workspaces"]');
//   check(anchor && root?.nextSibling === anchor, 'wrong native insertion point');
//   const toggle = root.querySelector('button[aria-controls="mv-sidebar-groups"]');
//   const list = root.querySelector('#mv-sidebar-groups');
//   check(toggle && list, 'portal children were not committed by react-dom');
//   const before = list.hidden;
//   toggle.click();
//   requestAnimationFrame(() => {
//     check(list.hidden !== before, 'portal click did not reach React');
//     toggle.click(); // restore folded preference
//     console.log('DSH rc.5 portal fallback PASS');
//   });
// })();
// After unmounting the plugin in the host, both IDs should be absent:
// document.querySelector('#marshal-sidebar-sections-portal, #marshal-vnext-styles') === null

test('group shortcut sends deduplicated @members and retains delivery and parsing failures', async t => {
    const group = { id: 'cross', name: '跨设备群', members: [{ name: '群主' }, { name: '成员' }] };
    const host = harness({ fetchOverride(url) {
        if (url.pathname === '/marshal/cross-groups/state') return Response.json({ groups: [group] });
        if (url.pathname === '/marshal/cross-groups/send') {
            return Response.json({ deliveries: [{ name: '成员', state: 'failed', code: 'offline' }] });
        }
    } });
    const owner = new AbortController();
    t.after(() => { owner.abort(); host.unmountReact(); });
    const render = () => host.expand({ type: host.MarshalSidebarGroupRoom, props: {
        route: { kind: 'cross', item: group }, ownerSignal: owner.signal,
    } });
    const input = () => find(render(), node => node.type === 'textarea');
    const sends = () => host.requests.filter(req => req.url.pathname === '/marshal/cross-groups/send');
    const send = async value => {
        input().props.onChange({ target: { value } });
        await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
        await flush();
    };
    render();
    await flush();
    await send('@成员 请跟进 @成员');
    assert.deepEqual(JSON.parse(sends()[0].body), { id: 'cross', text: '@成员 请跟进 @成员', mentions: ['成员'] });
    assert.match(text(render()), /部分成员失败：成员 offline/);
    await send('@不存在 请跟进');
    assert.match(text(render()), /发送失败：未找到 @ 成员：不存在/);
    assert.equal(input().props.value, '@不存在 请跟进');
    await send('@ 请跟进');
    assert.match(text(render()), /发送失败：无法解析 @ 提及/);
    assert.equal(sends().length, 1, 'invalid mentions must not silently send to the group leader');
});

test('local group shortcut matches the server mention punctuation and @全体 alias', async t => {
    const group = { id: 'group', name: '本机群', members: [{ name: '成员' }] };
    const host = harness({ fetchOverride(url) {
        if (url.pathname === '/marshal/groups/get') return Response.json({ group });
        if (url.pathname === '/marshal/groups/send') return Response.json({ deliveries: [] });
    } });
    const owner = new AbortController();
    t.after(() => { owner.abort(); host.unmountReact(); });
    const render = () => host.expand({ type: host.MarshalSidebarGroupRoom, props: {
        route: { kind: 'groups', item: group }, ownerSignal: owner.signal,
    } });
    render();
    await flush();
    const value = '@成员，@成员： 请跟进 @全体';
    find(render(), node => node.type === 'textarea').props.onChange({ target: { value } });
    await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    const sent = host.requests.find(req => req.url.pathname === '/marshal/groups/send');
    assert.deepEqual(JSON.parse(sent.body), { id: 'group', text: value, mentions: ['成员', 'all'] });
});

test('primary direct shortcut reuses the authenticated mainSession and does not create on lookup errors', async t => {
    const opened = [];
    let mode = 'ready', reply;
    const host = harness({
        async openSession(id) { opened.push(id); return mode !== 'refused'; },
        fetchOverride(url) {
            if (url.pathname !== '/marshal/agent-direct-sessions') return;
            if (mode === 'missing') return Response.json({ code: 'not-found' }, { status: 404 });
            if (mode === 'late') return new Promise(resolve => { reply = resolve; });
            return Response.json({ mainSession: mode === 'malformed' ? {} : { sessionId: 'real-direct' } });
        },
    });
    t.after(host.dispose);
    host.plugin.apply(host.ctx);
    await flush();
    const render = () => host.expand(host.render('sidebar.session.action', { wide: false }));
    const click = () => button(render(), '1:1 直连 · 主智能体').props.onClick();
    await click();
    assert.deepEqual(opened, ['real-direct']);
    const req = host.requests.find(req => req.url.pathname === '/marshal/agent-direct-sessions');
    assert.equal(req.method, undefined, 'fetch defaults to GET');
    assert.equal(req.url.searchParams.get('agentKey'), agent.agentKey);
    assert.equal(req.headers['x-marshal-csrf'], 'test');
    for (const [scenario, notice] of [['malformed', /暂无 1:1/], ['missing', /无法打开 1:1/]]) {
        mode = scenario;
        await click();
        assert.match(text(render()), notice);
        assert.deepEqual(opened, ['real-direct'], 'must not fall back to recent-ticket from overview');
        assert.equal(host.roomEvents.length, 0);
    }
    mode = 'refused';
    await click();
    assert.match(text(render()), /宿主无法打开 1:1/);
    mode = 'late';
    const late = click();
    await flush();
    host.dispose();
    assert.ok(host.requests.at(-1).signal.aborted);
    reply(Response.json({ mainSession: { sessionId: 'late-direct' } }));
    await late;
    assert.deepEqual(opened, ['real-direct', 'real-direct']);
    assert.ok(host.requests.every(req => req.url.pathname !== '/dsh-agents/api/run'));
});

test('a new primary agent can open its first direct session and sync a saved voice summary', async t => {
    const team = { id: 'squad', name: 'marshal-agent:coder', members: [] };
    const opened = [];
    let directId;
    const host = harness({
        openSession(id) { opened.push(id); },
        fetchOverride(url, init) {
            if (url.pathname === '/dsh-agents/api/member') {
                const { teamId, member } = JSON.parse(init.body);
                assert.equal(teamId, team.id);
                team.members.push({ ...member, id: agent.agentId });
                return Response.json({ team });
            }
            if (url.pathname === '/dsh-agents/api/state') return Response.json({ teams: [team] });
            if (url.pathname === '/marshal/desktop/overview') {
                // An unrelated run from overview must not be opened or used to sync guidance.
                return Response.json({ host: { deviceId: 'host' }, agents: { items: team.members.length ? [agent] : [] } });
            }
            if (url.pathname === '/marshal/agent-direct-sessions') {
                assert.equal(url.searchParams.get('agentKey'), agent.agentKey);
                return Response.json({ mainSession: directId ? { sessionId: directId } : null });
            }
            if (url.pathname === '/dsh-agents/api/run') {
                assert.equal(init.method, 'POST');
                assert.deepEqual(JSON.parse(init.body), { teamId: team.id, memberId: agent.agentId, purpose: 'direct' });
                assert.equal(directId, undefined, 'do not create another run on a repeat click');
                directId = 'first-direct';
                return Response.json({ run: { sessionId: directId, purpose: 'direct' } });
            }
            if (url.pathname === '/marshal/agents/guidance-sync') {
                assert.deepEqual(JSON.parse(init.body), { agentKey: agent.agentKey, guidanceText: '确认待办', taskIds: ['saved-task'] });
                return directId ? Response.json({ ok: true })
                    : Response.json({ ok: false, code: 'direct-session-not-found' }, { status: 404 });
            }
        },
    });
    t.after(() => { host.unmountReact(); host.dispose(); });
    host.plugin.apply(host.ctx);
    const sidebar = host.mount('sidebar.session.action', { wide: true });
    const overlay = host.mount('shell.overlay');
    await flush();
    assert.equal(button(sidebar(), '1:1 直连 · ' + agent.name), undefined);
    await host.fetchJson('dsh-agents/api/member', { teamId: team.id, member: { name: agent.name } });
    await flush();
    button(sidebar(), '语音通话 · ' + agent.name).props.onClick();
    await flush();
    find(overlay(), node => node.type === 'textarea').props.onChange({ target: { value: '确认待办' } });
    button(overlay(), '挂断并生成纪要').props.onClick();
    await flush();
    button(overlay(), '保存为 1:1 任务').props.onClick();
    await flush();
    button(overlay(), '汇总同步指导').props.onClick();
    await flush();
    assert.match(text(overlay()), /请先建立智能体的 1:1 直连会话/);

    await button(sidebar(), '1:1 直连 · ' + agent.name).props.onClick();
    await flush();
    assert.deepEqual(opened, ['first-direct']);
    button(overlay(), '汇总同步指导').props.onClick();
    await flush();
    assert.match(text(overlay()), /已同步指导/);
    await button(sidebar(), '1:1 直连 · ' + agent.name).props.onClick();
    assert.deepEqual(opened, ['first-direct', 'first-direct']);
    assert.equal(host.requests.filter(req => req.url.pathname === '/dsh-agents/api/run').length, 1);
});

test('voice provider moves through every state, times the session and submits authenticated summary actions', async () => {
    const host = harness();
    let connect, finish, emit, releases = 0;
    const mute = [];
    const voice = host.createVoiceCallProvider({
        connect({ onTranscript }) { emit = onTranscript; return new Promise(resolve => { connect = resolve; }); },
        setMuted(value) { mute.push(value); },
        end() { return new Promise(resolve => { finish = resolve; }); },
        dispose() { releases++; },
    });
    const states = [voice.getSnapshot().status];
    voice.subscribe(() => {
        const { status } = voice.getSnapshot();
        if (status !== states.at(-1)) states.push(status);
    });
    const connecting = voice.start(agent);
    assert.equal(voice.getSnapshot().status, 'connecting');
    connect();
    await connecting;
    assert.equal(voice.reset(), false);
    assert.equal(voice.cancel(), false);
    assert.equal(voice.getSnapshot().status, 'active');
    const active = () => host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice } });
    assert.match(text(active()), /00:00/);
    emit({ speaker: 'Coder', text: '下一步检查队列' });
    voice.setNotes('用户笔记');
    await voice.toggleMuted();
    assert.deepEqual(mute, [true]);
    assert.equal(voice.getSnapshot().muted, true);
    host.setNow(65_800);
    const ending = voice.end();
    assert.equal(voice.getSnapshot().status, 'ending');
    assert.equal(voice.reset(), false);
    finish({ summary: '检查队列' });
    await ending;
    assert.equal(host.mvVoiceDuration(voice.getSnapshot().duration), '01:05');
    assert.equal(voice.getSnapshot().summary, '检查队列\n\n用户笔记');
    assert.equal(voice.getSnapshot().transcript[0].text, '下一步检查队列');
    assert.ok(button(active(), '汇总同步指导').props.disabled);
    voice.editSummary('确认待办');
    await Promise.all([voice.saveSummary(), voice.saveSummary()]);
    await voice.syncGuidance();
    assert.deepEqual(host.requests.map(req => [req.url.pathname, req.method, JSON.parse(req.body)]), [
        ['/marshal/agent-tasks/create', 'POST', { agentKey: agent.agentKey, type: 'direct', title: '语音纪要 · 主智能体', lastSummary: '确认待办' }],
        ['/marshal/agents/guidance-sync', 'POST', { agentKey: agent.agentKey, guidanceText: '确认待办', taskIds: ['saved-task'] }],
    ]);
    assert.equal(host.requests[0].headers['x-marshal-csrf'], 'test');
    assert.ok(voice.getSnapshot().synced);
    voice.close();
    voice.dispose();
    host.unmountReact();
    assert.equal(host.timers.size, 0);
    assert.equal(releases, 1);
    assert.deepEqual(states, ['idle', 'connecting', 'active', 'ending', 'summary', 'idle']);
});

test('cancelled and disposed voice sessions ignore late adapter results and abort in-flight writes', async () => {
    const host = harness({ fetchOverride: (url, { signal }) => {
        if (url.pathname === '/marshal/agent-tasks/create') {
            return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        }
    } });
    let complete, connectSignal, releases = 0, ends = 0;
    const pending = host.createVoiceCallProvider({
        connect({ signal }) { connectSignal = signal; return new Promise(resolve => { complete = resolve; }); },
        end() { ends++; },
        dispose() { releases++; },
    });
    const changes = [];
    pending.subscribe(() => changes.push(pending.getSnapshot().status));
    const start = pending.start(agent);
    assert.equal(pending.reset(), false);
    await pending.end();
    assert.equal(pending.getSnapshot().status, 'connecting', 'end is only legal after activation');
    assert.equal(pending.cancel(), true);
    assert.ok(connectSignal.aborted);
    complete();
    await start;
    assert.equal(pending.getSnapshot().status, 'idle');
    assert.equal(pending.getSnapshot().outcome, 'cancelled');
    assert.equal(pending.cancel(), false);
    assert.deepEqual(changes, ['connecting', 'idle']);
    assert.equal(ends, 0);
    pending.dispose();
    assert.equal(releases, 1);
    await pending.start(agent);
    assert.equal(pending.getSnapshot().status, 'idle');

    const local = host.createLocalVoiceSessionProvider();
    await local.start(agent);
    local.setNotes('待保存');
    await local.end();
    const save = local.saveSummary();
    await flush();
    assert.equal(host.requests[0].signal.aborted, false);
    local.dispose();
    await save;
    assert.ok(host.requests[0].signal.aborted);
    assert.equal(local.getSnapshot().status, 'idle');
});

test('failed voice connection emits an idle error without creating a summary and can be retried', async () => {
    const host = harness();
    let attempts = 0, released = 0;
    const voice = host.createVoiceCallProvider({
        connect() { if (++attempts === 1) throw Error('connect failed'); },
        end() { assert.fail('failed connections must not invoke end'); },
        dispose() { released++; },
    });
    const changes = [];
    voice.subscribe(() => changes.push(voice.getSnapshot().status));
    await voice.start(agent);
    assert.deepEqual(changes, ['connecting', 'idle']);
    assert.equal(voice.getSnapshot().outcome, 'error');
    assert.match(text(host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice } })), /无法建立语音会话/);
    assert.equal(voice.reset(), true);
    assert.equal(voice.getSnapshot().outcome, undefined);
    await voice.start(agent);
    assert.equal(voice.getSnapshot().status, 'active');
    voice.dispose();
    assert.equal(released, 2);
    assert.equal(changes.at(-1), 'active', 'destruction does not emit an active-to-idle transition');
});

test('rejected hangup clears the active session without allowing summary writes', async () => {
    const host = harness();
    let rejectEnd, connectionSignal, endingSignal, releases = 0;
    const voice = host.createVoiceCallProvider({
        connect({ signal }) { connectionSignal = signal; },
        end({ signal }) {
            endingSignal = signal;
            return new Promise((_, reject) => { rejectEnd = reject; });
        },
        dispose() { releases++; },
    });
    await voice.start(agent, { targetTicketId: 'ticket' });
    voice.setNotes('不得保存的笔记');
    const states = [voice.getSnapshot().status];
    voice.subscribe(() => states.push(voice.getSnapshot().status));
    const ending = voice.end();
    assert.equal(voice.getSnapshot().status, 'ending');
    await Promise.all([voice.saveSummary(), voice.syncGuidance()]);
    assert.equal(endingSignal.aborted, false);
    rejectEnd(Error('hangup failed'));
    await ending;
    assert.deepEqual(states, ['active', 'ending', 'idle']);
    assert.deepEqual({ ...voice.getSnapshot() }, {
        status: 'idle', outcome: 'error', message: '语音连接结束失败，未生成纪要。',
    });
    assert.ok(connectionSignal.aborted);
    assert.ok(endingSignal.aborted);
    await Promise.all([voice.saveSummary(), voice.syncGuidance()]);
    assert.equal(host.requests.length, 0);
    voice.dispose();
    assert.equal(releases, 1);
});

test('optional host slots and services degrade, and the style disposer is reference counted and idempotent', async () => {
    const host = harness({ legacy: true });
    const disposeOne = host.ensureMarshalVnextStyles(), disposeTwo = host.ensureMarshalVnextStyles();
    disposeOne();
    disposeOne();
    assert.ok(host.document.getElementById('marshal-vnext-styles'));
    host.plugin.apply(host.ctx);
    assert.ok(host.registrations.has('main'));
    assert.ok(host.registrations.has('sidebar.panellist'));
    assert.equal(host.registrations.has('shell.overlay'), false);
    host.dispose();
    disposeTwo();
    assert.equal(host.document.getElementById('marshal-vnext-styles'), null);
    await flush();
});

test('vNext shards add no polling, external imports or emoji UI and keep bundle ordering', () => {
    for (const name of ['05-vnext-styles', '15-sidebar-left', '22-voice-call', '70-plugin-register']) {
        assert.doesNotMatch(read(`src/${name}.js`), /setInterval\s*\(|\brequire\s*\(|\p{Extended_Pictographic}/u);
    }
    assert.doesNotMatch(read('src/70-plugin-register.js'), /installSidebarWorkspaceSwitch\s*\(/);
    assert.ok(bundle.indexOf('function MemoryPage(') < bundle.indexOf('function AgentDirectChatsView('));
});

test('mvEncodePcm16Wav resamples 48kHz audio to 16kHz 16-bit mono RIFF WAV', () => {
    const host = harness();
    assert.equal(host.mvEncodePcm16Wav([], 48000).length, 0);
    const input = new Float32Array(4800);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    const wav = host.mvEncodePcm16Wav([input.subarray(0, 2400), input.subarray(2400)], 48000, 16000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF');
    assert.equal(new TextDecoder().decode(wav.subarray(8, 12)), 'WAVE');
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(24, true), 16000);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.getUint32(40, true), 1600 * 2);
    assert.equal(wav.byteLength, 44 + 1600 * 2);
});

test('live voice provider runs SenseVoice prepare, VAD turn, SSE streaming, TTS queue, Barge-in, PTT, and cleanup', async () => {
    const host = harness();
    const encoder = new TextEncoder();
    let sttReady = false;
    let transcribeCalls = 0;
    const ttsCalls = [];
    const turnBodies = [];
    let summaryBody = null;
    let trackStops = 0;
    let ctxClosed = 0;
    let audioProcess = null;
    const createdUrls = [];
    const revokedUrls = [];
    const playedAudios = [];

    const sseStream = events => new ReadableStream({
        start(controller) {
            for (const { event, data } of events) {
                controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            }
            controller.close();
        },
    });

    const mockFetch = async (url, init = {}) => {
        const pathname = new URL(url).pathname;
        const body = init.body ? JSON.parse(init.body) : undefined;
        if (pathname === '/marshal/voice/capabilities') {
            return Response.json({
                stt: { available: true, ready: sttReady, phase: sttReady ? 'ready' : 'idle', providerId: 'sensevoice-local' },
                tts: {
                    defaultProvider: 'edge',
                    defaultVoice: 'zh-CN-YunjianNeural',
                    providers: [
                        { id: 'edge', label: 'Edge Neural', ready: true },
                        { id: 'local', label: 'Local Neural', ready: false, installHint: 'place onnx' },
                        { id: 'system', label: 'macOS say', ready: true },
                    ],
                },
                llmAvailable: true,
            });
        }
        if (pathname === '/marshal/voice/prepare') {
            sttReady = true;
            return Response.json({ ok: true, stt: { available: true, ready: true, phase: 'ready' } });
        }
        if (pathname === '/marshal/voice/transcribe') {
            transcribeCalls += 1;
            assert.ok(typeof body.audioBase64 === 'string' && body.audioBase64.length > 50);
            const texts = ['查看今天的工单进度', '先停一下，重点看移动端', '按住说一条确认'];
            return Response.json({ text: texts[transcribeCalls - 1] ?? '收到', language: 'zh' });
        }
        if (pathname === '/marshal/voice/turn') {
            turnBodies.push(body);
            if (turnBodies.length === 1) {
                return new Response(sseStream([
                    { event: 'delta', data: { text: '好的，正在排查。' } },
                    { event: 'sentence', data: { text: '好的，正在排查。' } },
                    { event: 'delta', data: { text: '稍后同步结果。' } },
                    { event: 'sentence', data: { text: '稍后同步结果。' } },
                    { event: 'done', data: { text: '好的，正在排查。稍后同步结果。' } },
                ]), { headers: { 'content-type': 'text/event-stream' } });
            }
            return new Response(sseStream([
                { event: 'delta', data: { text: '收到，立刻切到移动端。' } },
                { event: 'sentence', data: { text: '收到，立刻切到移动端。' } },
                { event: 'done', data: { text: '收到，立刻切到移动端。' } },
            ]), { headers: { 'content-type': 'text/event-stream' } });
        }
        if (pathname === '/marshal/voice/tts') {
            ttsCalls.push(body);
            return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
                headers: { 'content-type': 'audio/mpeg', 'x-marshal-tts-provider': body.provider || 'edge' },
            });
        }
        if (pathname === '/marshal/voice/summarize') {
            summaryBody = body;
            return Response.json({ summary: '## 语音纪要\n- 已确认优先处理移动端工单' });
        }
        throw Error('unexpected voice endpoint: ' + pathname);
    };

    class FakeAudioContext {
        sampleRate = 16000;
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createScriptProcessor() {
            const node = {
                set onaudioprocess(fn) { audioProcess = fn; },
                get onaudioprocess() { return audioProcess; },
                connect() {},
                disconnect() {},
            };
            return node;
        }
        createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
        async resume() {}
        async close() { ctxClosed += 1; }
    }

    class FakeAudio {
        paused = false;
        constructor(src) { this.src = src; playedAudios.push(this); }
        play() { return Promise.resolve(); }
        pause() { this.paused = true; }
    }

    const fakeUrl = {
        createObjectURL() {
            const u = 'blob:voice-' + (createdUrls.length + 1);
            createdUrls.push(u);
            return u;
        },
        revokeObjectURL(u) { revokedUrls.push(u); },
    };

    const voice = host.createLiveVoiceCallProvider({
        fetch: mockFetch,
        getUserMedia: async constraints => {
            assert.equal(constraints.audio.echoCancellation, true);
            assert.equal(constraints.audio.noiseSuppression, true);
            assert.equal(constraints.audio.autoGainControl, true);
            return { getTracks: () => [{ stop() { trackStops += 1; } }] };
        },
        AudioContext: FakeAudioContext,
        Audio: FakeAudio,
        URL: fakeUrl,
    });

    const pushFrame = (amplitude, count = 1) => {
        const frame = new Float32Array(2048); // 128ms @ 16kHz
        frame.fill(amplitude);
        for (let i = 0; i < count; i++) {
            audioProcess?.({ inputBuffer: { getChannelData: () => frame } });
        }
    };

    await voice.start(agent, { targetTicketId: 'ticket' });
    assert.equal(voice.getSnapshot().status, 'active');
    assert.equal(voice.getSnapshot().sttNeedsPrepare, true);
    assert.match(text(host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice } })), /准备模型/);

    voice.prepareStt();
    await flush();
    await flush();
    assert.equal(voice.getSnapshot().sttNeedsPrepare, false);

    // Speak 384ms (3 frames) + 768ms silence (6 frames) -> triggers VAD endpointing
    pushFrame(0.08, 3);
    pushFrame(0, 6);
    for (let i = 0; i < 12; i++) await flush();

    assert.equal(transcribeCalls, 1);
    assert.equal(turnBodies.length, 1);
    assert.equal(turnBodies[0].text, '查看今天的工单进度');
    assert.equal(turnBodies[0].targetTicketId, 'ticket');
    assert.equal(ttsCalls.length, 2);
    assert.equal(ttsCalls[0].provider, 'edge');
    assert.equal(voice.getSnapshot().phase, 'speaking');
    assert.equal(playedAudios.length, 1);
    assert.equal(playedAudios[0].paused, false);

    // Automatic Barge-in while speaking: 3 frames (384ms >= 260ms) above 0.048 threshold
    pushFrame(0.09, 3);
    assert.equal(playedAudios[0].paused, true);
    assert.equal(voice.getSnapshot().phase, 'listening');
    assert.match(voice.getSnapshot().message, /已打断/);
    // Finish barge-in utterance with 768ms silence -> submits second turn
    pushFrame(0, 6);
    for (let i = 0; i < 12; i++) await flush();

    assert.equal(transcribeCalls, 2);
    assert.equal(turnBodies[1].text, '先停一下，重点看移动端');
    assert.equal(voice.getSnapshot().phase, 'speaking');

    // Manual interrupt & switch to PTT + system TTS
    voice.interrupt();
    assert.equal(voice.getSnapshot().phase, 'listening');
    voice.setMode('ptt');
    voice.setTts('system');
    assert.equal(voice.getSnapshot().mode, 'ptt');
    assert.equal(voice.getSnapshot().phase, 'ptt');
    voice.setPttActive(true);
    pushFrame(0.06, 2);
    voice.setPttActive(false);
    for (let i = 0; i < 12; i++) await flush();

    assert.equal(transcribeCalls, 3);
    assert.equal(ttsCalls.at(-1).provider, 'system');
    assert.equal(ttsCalls.at(-1).voice, undefined, 'switching to system TTS must clear stale Edge neural voice');

    // Hang up and verify /summarize + full hardware/URL cleanup
    voice.setNotes('手动补充：今天下班前复查');
    await voice.end();
    assert.equal(voice.getSnapshot().status, 'summary');
    assert.equal(voice.getSnapshot().summary, '## 语音纪要\n- 已确认优先处理移动端工单');
    assert.equal(summaryBody.notes, '手动补充：今天下班前复查');
    assert.ok(summaryBody.transcript.length >= 4);
    assert.equal(trackStops, 1);
    assert.equal(ctxClosed, 1);
    assert.equal(revokedUrls.length, createdUrls.length);
    voice.dispose();
});

test('live voice provider gracefully degrades to local notes when mic is denied or backend is unavailable', async () => {
    const host = harness();
    const denied = host.createLiveVoiceCallProvider({
        fetch: async () => Response.json({
            stt: { available: true, ready: true },
            tts: { defaultProvider: 'edge', providers: [{ id: 'edge', ready: true }] },
            llmAvailable: true,
        }),
        getUserMedia: async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); },
        AudioContext: class {},
    });
    await denied.start(agent);
    assert.equal(denied.getSnapshot().status, 'active');
    assert.equal(denied.getSnapshot().fallbackLocal, true);
    assert.equal(denied.getSnapshot().phase, 'notes');
    assert.match(text(host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice: denied } })), /本地笔记模式，不录音/);
    denied.setNotes('降级笔记内容');
    await denied.end();
    assert.equal(denied.getSnapshot().status, 'summary');
    assert.equal(denied.getSnapshot().summary, '降级笔记内容');
    denied.dispose();

    const offline = host.createLiveVoiceCallProvider({
        fetch: async () => new Response('Not Found', { status: 404 }),
        getUserMedia: async () => assert.fail('must not request mic when backend voice is unavailable'),
        AudioContext: class {},
    });
    await offline.start(agent);
    assert.equal(offline.getSnapshot().status, 'active');
    assert.equal(offline.getSnapshot().fallbackLocal, true);
    assert.match(offline.getSnapshot().message, /本地笔记模式/);
    offline.dispose();

    // Old host without speechToText (stt.available === false, llmAvailable === true) degrades without requesting mic
    const noStt = host.createLiveVoiceCallProvider({
        fetch: async () => Response.json({
            stt: { available: false, ready: false, phase: 'unavailable' },
            tts: { defaultProvider: 'edge', providers: [{ id: 'edge', ready: true }] },
            llmAvailable: true,
        }),
        getUserMedia: async () => assert.fail('must not request mic when STT is unavailable'),
        AudioContext: class {},
    });
    await noStt.start(agent);
    assert.equal(noStt.getSnapshot().fallbackLocal, true);
    assert.match(noStt.getSnapshot().message, /SenseVoice/);
    noStt.dispose();
});

test('live voice provider handles cancel/reconnect mic race, SenseVoice downloading/standby, 403 refresh, and mute track toggle', async () => {
    let sessionRefreshes = 0;
    const host = harness({
        fetchOverride(url) {
            if (url.pathname === '/marshal/memory/session') {
                sessionRefreshes += 1;
                host.document.cookie = 'marshal-memory-csrf=refreshed-csrf-' + sessionRefreshes;
                return Response.json({ ok: true, csrf: 'refreshed-csrf-' + sessionRefreshes });
            }
        },
    });
    let micCall = 0;
    let resolveMic1;
    const stoppedStreams = [];
    const track2 = { enabled: true, stop() { stoppedStreams.push(2); } };
    const track1 = { enabled: true, stop() { stoppedStreams.push(1); } };
    let capsCalls = 0;
    const seenCsrf = [];

    const voice = host.createLiveVoiceCallProvider({
        fetch: async (url, init) => {
            const path = new URL(url, 'http://127.0.0.1:21081').pathname;
            if (path === '/marshal/voice/capabilities') {
                capsCalls += 1;
                seenCsrf.push(init?.headers?.['x-marshal-csrf'] || '');
                if (capsCalls === 1) {
                    return Response.json({ ok: false, code: 'unauthorized' }, { status: 403 });
                }
                return Response.json({
                    stt: { available: true, ready: true, preparing: false, phase: 'standby' },
                    tts: { defaultProvider: 'edge', defaultVoice: 'zh-CN-XiaoxiaoNeural', providers: [{ id: 'edge', ready: true }] },
                    llmAvailable: true,
                });
            }
            return Response.json({ ok: true });
        },
        getUserMedia: () => {
            micCall += 1;
            if (micCall === 1) {
                return new Promise(resolve => { resolveMic1 = () => resolve({ getTracks: () => [track1], getAudioTracks: () => [track1] }); });
            }
            return Promise.resolve({ getTracks: () => [track2], getAudioTracks: () => [track2] });
        },
        AudioContext: class {
            constructor() { this.sampleRate = 16000; this.destination = {}; }
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
            createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
            createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        },
    });

    // Call 1 blocks on getUserMedia (after 403 unauthorized auto-refresh succeeds)
    const start1 = voice.start(agent);
    for (let i = 0; i < 6; i++) await flush();
    assert.equal(voice.getSnapshot().status, 'connecting');
    assert.equal(capsCalls, 2, '403 unauthorized refreshed session and retried');
    assert.equal(sessionRefreshes, 1);
    assert.equal(seenCsrf[1], 'refreshed-csrf-1');
    assert.equal(voice.getSnapshot().sttNeedsPrepare, false, 'standby phase is ready');

    // Cancel Call 1 while getUserMedia is still pending, then immediately start Call 2
    voice.cancel();
    await voice.start(agent);
    assert.equal(voice.getSnapshot().status, 'active');
    assert.equal(voice.getSnapshot().fallbackLocal, false);

    // Now Call 1's stale getUserMedia resolves: must stop ONLY track1 and leave Call 2 untouched
    resolveMic1();
    await start1;
    await flush();
    assert.deepEqual(stoppedStreams, [1], 'stale call 1 mic stream stopped immediately');
    assert.equal(voice.getSnapshot().status, 'active');
    assert.equal(voice.getSnapshot().fallbackLocal, false);

    // Muting disables audio track hardware capture
    await voice.toggleMuted();
    assert.equal(track2.enabled, false);
    await voice.toggleMuted();
    assert.equal(track2.enabled, true);

    await voice.end();
    assert.deepEqual(stoppedStreams, [1, 2]);
    voice.dispose();
});

test('DeviceStatusDrawer renders inline auto-rotating phone pairing QR via /marshal/account/pairing and cleans up on close', async () => {
    const pairBodies = [];
    const host = harness({
        fetchOverride(url, init) {
            if (url.pathname === '/marshal/account/pairing') {
                assert.equal(init.headers['x-marshal-account'], '1');
                pairBodies.push(JSON.parse(init.body || '{}'));
                const code = 'code-' + pairBodies.length;
                return Response.json({
                    ok: true,
                    code,
                    url: `marshal://pair?code=${code}&hub=https%3A%2F%2Fhub.example`,
                    expiresAt: Date.now() + 60_000,
                    svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
                });
            }
        },
    });
    const renderDrawer = open => host.expand({
        type: host.DeviceStatusDrawer,
        props: {
            open,
            onClose() {},
            status: { hubOnline: true, hubConfigured: true, deviceId: 'mac', dashboardUrl: 'https://hub.example/marshal', devices: [] },
            onRefresh() {},
            onOpenRemote() {},
        },
    });
    const initial = renderDrawer(true);
    const showBtn = button(initial, '显示配对二维码');
    assert.ok(showBtn);
    showBtn.props.onClick();
    await flush();
    await flush();
    const withQr = renderDrawer(true);
    const img = find(withQr, node => node.type === 'img' && node.props?.alt === '手机配对二维码');
    assert.ok(img, 'QR code renders via safe data:image/svg+xml img');
    assert.ok(img.props.src.startsWith('data:image/svg+xml;charset=utf-8,'));
    assert.equal(pairBodies.length, 1);

    // Manual rotate passes previous code as replace
    button(withQr, '立即换码').props.onClick();
    await flush();
    await flush();
    assert.deepEqual(pairBodies[1], { replace: 'code-1' });

    // Closing drawer clears all pairing timers
    renderDrawer(false);
    host.unmountReact();
    assert.equal(host.timers.size, 0);
});

test('live voice provider displays background task progress bar and proactively speaks callback when silent', async () => {
    const host = harness();
    let eventsController = null;
    const playedBlobs = [];
    const encoder = new TextEncoder();

    const voice = host.createLiveVoiceCallProvider({
        fetch: async (url) => {
            const path = new URL(url, 'http://127.0.0.1:21081').pathname;
            if (path === '/marshal/voice/capabilities') {
                return Response.json({
                    ok: true,
                    warmupSupported: true,
                    voiceEventsSupported: true,
                    stt: { available: true, ready: true, phase: 'ready' },
                    tts: { defaultProvider: 'edge', providers: [{ id: 'edge', ready: true, voices: [{ id: 'zh-CN-YunjianNeural', label: '云健' }] }] },
                    llmAvailable: true,
                });
            }
            if (path === '/marshal/voice/events') {
                return new Response(new ReadableStream({
                    start(ctrl) { eventsController = ctrl; },
                }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
            }
            return Response.json({ ok: true });
        },
        getUserMedia: async () => ({ getTracks: () => [{ enabled: true, stop() {} }], getAudioTracks: () => [{ enabled: true, stop() {} }] }),
        AudioContext: class {
            constructor() { this.sampleRate = 16000; this.destination = {}; }
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
            createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
            createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        },
        Audio: class {
            constructor(src) { this.src = src; playedBlobs.push(src); }
            play() {
                queueMicrotask(() => this.onended?.());
                return Promise.resolve();
            }
            pause() {}
        },
        URL: { createObjectURL: () => 'blob:proactive-cb', revokeObjectURL() {} },
    });

    await voice.start(agent);
    for (let i = 0; i < 6; i++) await flush();
    assert.ok(eventsController, 'connected to /marshal/voice/events SSE');

    // 1. Server pushes running background task progress
    eventsController.enqueue(encoder.encode(
        'event: task-status\ndata: ' + JSON.stringify({
            taskId: 't-1',
            task: '检查 Antigravity CLI 安装版本',
            status: 'running',
            stepLabel: '正在执行：终端命令（第 1 步）',
            toolCount: 1,
        }) + '\n\n',
    ));
    for (let i = 0; i < 4; i++) await flush();
    const runningView = text(host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice } }));
    assert.match(runningView, /后台办差中/);
    assert.match(runningView, /正在执行：终端命令（第 1 步）/);
    assert.match(runningView, /检查 Antigravity CLI 安装版本/);

    // 2. Server proactively pushes spoken callback while user is completely silent
    const fakeAudioB64 = Buffer.from('PROACTIVE_MP3').toString('base64');
    eventsController.enqueue(encoder.encode(
        'event: callback-sentence\ndata: ' + JSON.stringify({ taskId: 't-1', index: 0, text: '皇上，查清楚了，本机已装好最新版。' }) + '\n\n'
        + 'event: callback-audio\ndata: ' + JSON.stringify({ taskId: 't-1', index: 0, mime: 'audio/mpeg', audioBase64: fakeAudioB64 }) + '\n\n'
        + 'event: callback-done\ndata: ' + JSON.stringify({ taskId: 't-1', text: '皇上，查清楚了，本机已装好最新版。', status: 'completed' }) + '\n\n'
        + 'event: task-status\ndata: ' + JSON.stringify({ taskId: 't-1', task: '检查 Antigravity CLI 安装版本', status: 'completed', stepLabel: '已完成复命', toolCount: 1 }) + '\n\n',
    ));
    for (let i = 0; i < 10; i++) await flush();

    assert.equal(playedBlobs.length, 1, 'proactively played callback audio without user speaking');
    const doneSnap = voice.getSnapshot();
    assert.equal(doneSnap.bgTask?.status, 'completed');
    assert.ok(doneSnap.transcript.some(line => line.text.includes('本机已装好最新版')), 'proactive callback appended to call transcript');
    const doneView = text(host.expand({ type: host.MarshalVoiceCallOverlay, props: { voice } }));
    assert.match(doneView, /后台办差已完成/);
    assert.match(doneView, /已完成复命/);

    await voice.end();
    voice.dispose();

    // 3. Semantic incomplete-utterance detection & mid-sentence pause continuation ('我让你查的是。' + 'Antigravity CLI')
    assert.equal(host.mvIsIncompleteUtterance('我让你查的是。'), true);
    assert.equal(host.mvIsIncompleteUtterance('现在班职那个你查找一下本地的。'), true);
    assert.equal(host.mvIsIncompleteUtterance('帮我查一下。'), true);
    assert.equal(host.mvIsIncompleteUtterance('查看今天的工单进度'), false);
    assert.equal(host.mvIsIncompleteUtterance('你好，能听见吗？'), false);
    assert.equal(host.mvIsIncompleteUtterance('好的'), false);

    let sttIdx = 0;
    const mergedTurns = [];
    let captureCb = null;
    const contVoice = host.createLiveVoiceCallProvider({
        fetch: async (url, init) => {
            const path = new URL(url, 'http://127.0.0.1:21081').pathname;
            if (path === '/marshal/voice/capabilities') {
                return Response.json({
                    ok: true,
                    stt: { available: true, ready: true, phase: 'ready' },
                    tts: { defaultProvider: 'edge', providers: [{ id: 'edge', ready: true }] },
                    llmAvailable: true,
                });
            }
            if (path === '/marshal/voice/transcribe') {
                sttIdx += 1;
                return Response.json({ text: sttIdx === 1 ? '我让你查的是。' : 'Antigravity CLI', language: 'zh' });
            }
            if (path === '/marshal/voice/turn') {
                mergedTurns.push(JSON.parse(init.body).text);
                return new Response(new ReadableStream({
                    start(ctrl) {
                        ctrl.enqueue(encoder.encode('event: done\ndata: {"text":"臣明白了。"}\n\n'));
                        ctrl.close();
                    },
                }), { headers: { 'content-type': 'text/event-stream' } });
            }
            return Response.json({ ok: true });
        },
        getUserMedia: async () => ({ getTracks: () => [{ enabled: true, stop() {} }], getAudioTracks: () => [{ enabled: true, stop() {} }] }),
        AudioContext: class {
            constructor() { this.sampleRate = 16000; this.destination = {}; }
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
            createScriptProcessor() {
                return { connect() {}, disconnect() {}, set onaudioprocess(fn) { captureCb = fn; }, get onaudioprocess() { return captureCb; } };
            }
            createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        },
    });
    const emitPcm = (amp, n) => {
        const f = new Float32Array(2048);
        f.fill(amp);
        for (let i = 0; i < n; i++) captureCb?.({ inputBuffer: { getChannelData: () => f } });
    };
    await contVoice.start(agent);
    // First half: '我让你查的是。' -> pauses 768ms -> held for continuation without premature LLM turn!
    emitPcm(0.06, 3);
    emitPcm(0, 6);
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(sttIdx, 1);
    assert.equal(mergedTurns.length, 0, 'must NOT interrupt user mid-sentence on dangling fragment');
    // User finishes speaking: 'Antigravity CLI' -> merged into one clean turn!
    emitPcm(0.06, 3);
    emitPcm(0, 6);
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(sttIdx, 2);
    assert.deepEqual(mergedTurns, ['我让你查的是 Antigravity CLI']);
    contVoice.dispose();

    // 4. Anti-head-clipping: 240ms lead-in buffer prepended to first utterance & sub-audible keepAlive oscillator lifecycle
    const makeFakeAudioBuf = (len, sr = 24000, fillVal = 0.5) => {
        const ch0 = new Float32Array(len);
        ch0.fill(fillVal);
        return { numberOfChannels: 1, length: len, sampleRate: sr, getChannelData: () => ch0 };
    };
    const fakeCtxFactory = { createBuffer: (_ch, total, sr) => makeFakeAudioBuf(total, sr, 0) };
    const rawBuf = makeFakeAudioBuf(2400, 24000, 0.42);
    const paddedBuf = host.mvPrependLeadInBuffer(fakeCtxFactory, rawBuf, 0.24);
    assert.equal(paddedBuf.length, 2400 + Math.round(24000 * 0.24), 'prepends 240ms cushion frames');
    assert.ok(Math.abs(paddedBuf.getChannelData(0)[0]) < 0.001, 'leading frames are sub-audible prime');
    assert.ok(Math.abs(paddedBuf.getChannelData(0)[paddedBuf.length - 1] - 0.42) < 1e-6, 'speech samples preserved intact after lead-in');
});

test('MarshalAgentEmbeddedPane binds directly to real local DSH session and NativeBody preserves + attachment button', async () => {
    const host = harness({
        fetchOverride(url) {
            if (url.pathname === '/marshal/agents/direct-open') {
                return Response.json({
                    ok: true,
                    created: true,
                    agent: { agentKey: 'squad/chancellor', name: '丞相', isPrimary: true },
                    mainSession: { id: 'session-real-chancellor', sessionId: 'session-real-chancellor' },
                    managedSessions: [],
                    subSessions: [],
                });
            }
        },
    });

    host.plugin.apply(host.ctx);
    // 1. NativeBody CSS regression check: direct native mode injects no style tag hiding composer buttons;
    //    bridge mode keeps :not([aria-haspopup="listbox"]) so DSH's + file/image picker stays visible.
    const directBody = host.render('marshal.native.body', {
        nativeSession: true,
        sessionId: 'session-real-chancellor',
        renderFactorySlot: (slot, props) => ({ type: 'div', props: { 'data-slot': slot, ...props } }),
    });
    assert.match(directBody.props.className, /marshal-native-conversation--direct/);
    const directStyle = find(directBody, n => n.type === 'style');
    assert.equal(directStyle, undefined, 'direct native session does not hide any composer menus or + attachment button');

    const bridgeBody = host.render('marshal.native.body', {
        nativeSession: false,
        sessionId: 'marshal-view:remote-1',
        renderFactorySlot: (slot, props) => ({ type: 'div', props: { 'data-slot': slot, ...props } }),
    });
    assert.match(bridgeBody.props.className, /marshal-native-conversation--bridge/);
    const bridgeStyle = find(bridgeBody, n => n.type === 'style');
    assert.ok(bridgeStyle, 'bridge mode scopes unsupported header controls');
    assert.match(String(bridgeStyle.props.children), /:not\(\[aria-haspopup="listbox"\]\)/, 'never hides + attachment listbox button');

    // 2. MarshalAgentEmbeddedPane retains real session-real-chancellor directly (not synthetic marshal-view:*) so fileUpload works
    const retainedIds = [];
    let openedCount = 0;
    let releasedCount = 0;
    let refreshedCount = 0;
    const marshalContext = {
        sessions: {
            refresh() { refreshedCount += 1; return Promise.resolve(); },
            binding() { return undefined; },
            retainAgentScope(id) {
                retainedIds.push(id);
                return {
                    sessionId: id,
                    binding: {
                        sessionId: id,
                        session: {
                            sessionId: id,
                            open() { openedCount += 1; return Promise.resolve(); },
                        },
                    },
                    release() { releasedCount += 1; },
                };
            },
        },
    };
    let providerSession = null;
    let slotProps = null;
    const SessionProvider = ({ session, children }) => { providerSession = session; return children; };
    const renderSlot = (name, props) => { slotProps = { name, props }; return { type: 'div', props: { 'data-rendered': name } }; };

    const paneProps = {
        agent: { squadId: 'squad', id: 'chancellor', agentKey: 'squad/chancellor', name: '丞相', isPrimary: true },
        marshalContext,
        SessionProvider,
        renderSlot,
    };
    host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });
    for (let i = 0; i < 6; i++) await flush();
    host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });
    for (let i = 0; i < 4; i++) await flush();
    host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });

    assert.deepEqual(retainedIds, ['session-real-chancellor'], 'retains genuine DSH sessionId directly without synthetic marshal-view wrapper');
    assert.equal(openedCount, 1, 'opens native DSH session event stream');
    assert.equal(refreshedCount, 1, 'refreshes session catalog when newly created');
    assert.equal(providerSession?.sessionId, 'session-real-chancellor');
    assert.deepEqual(JSON.parse(JSON.stringify(slotProps)), { name: 'marshal.native.body', props: { canSend: true, reason: '', nativeSession: true } });

    host.unmountReact();
    assert.equal(releasedCount, 1, 'releases retained native session reference on unmount');
});

test('DSH 0.3.0-rc.2 MarshalAgentEmbeddedPane retains conversation facet for history projection and routed direct view exposes onOpenMemory', async () => {
    const host = harness({
        fetchOverride: async url => {
            if (url.pathname === '/marshal/agents/direct-open') {
                return Response.json({
                    ok: true,
                    agentKey: 'squad/chancellor',
                    agent: { agentKey: 'squad/chancellor', teamId: 'squad', agentId: 'chancellor', name: '丞相', isPrimary: true },
                    mainSession: { id: 'session-rc2-history', sessionId: 'session-rc2-history', running: false, status: 'idle', title: '丞相' },
                    subSessions: [],
                    managedSessions: [],
                    created: false,
                });
            }
            if (url.pathname === '/marshal/agents/sessions') {
                return Response.json({
                    ok: true,
                    sessions: [
                        { sessionId: 'session-rc2-history', teamId: 'squad', memberId: 'chancellor', agentName: '丞相', title: '昨日奏折', createdAt: 1000, updatedAt: 2000 },
                    ],
                });
            }
            if (url.pathname === '/dsh-agents/api/state' || url.pathname === '/marshal/agents/state') {
                return new Response(JSON.stringify({ ok: false, code: 'unauthorized' }), { status: 401 });
            }
        },
    });
    host.plugin.apply(host.ctx);

    const known = new Set();
    const facetCounts = new Map();
    let bootstrapReleases = 0;
    let convReleases = 0;
    const marshalContext = {
        sessions: {
            binding() { return undefined; },
            retainAgentScope(id) {
                known.add(id);
                return {
                    sessionId: id,
                    binding: { sessionId: id, session: { sessionId: id, open: () => Promise.resolve() } },
                    release() { bootstrapReleases += 1; },
                };
            },
            retain(id, opts = {}) {
                if (!known.has(id)) throw new Error('unknown session ' + id);
                if (opts.facets?.conversation) facetCounts.set(id, (facetCounts.get(id) ?? 0) + 1);
                return {
                    sessionId: id,
                    ready: Promise.resolve(),
                    binding: { sessionId: id, session: { sessionId: id, open: () => Promise.resolve() } },
                    release() {
                        convReleases += 1;
                        if (opts.facets?.conversation) facetCounts.set(id, (facetCounts.get(id) ?? 1) - 1);
                    },
                };
            },
        },
    };

    let providerSession = null;
    const SessionProvider = ({ session, children }) => { providerSession = session; return children; };
    const renderSlot = name => ({ type: 'div', props: { 'data-slot': name } });
    const memoryClicks = [];
    const paneProps = {
        agent: { teamId: 'squad', agentId: 'chancellor', agentKey: 'squad/chancellor', name: '丞相', isPrimary: true },
        marshalContext,
        SessionProvider,
        renderSlot,
        onOpenMemory: id => memoryClicks.push(id),
    };
    host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });
    for (let i = 0; i < 6; i++) await flush();
    host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });
    for (let i = 0; i < 4; i++) await flush();
    const tree = host.expand({ type: host.MarshalAgentEmbeddedPane, props: paneProps });

    assert.equal(facetCounts.get('session-rc2-history'), 1, 'retains conversation facet so DSH 0.3.0-rc.2 BoundConversation renders history');
    assert.equal(bootstrapReleases, 1, 'releases temporary retainAgentScope handle immediately after retain succeeds');
    assert.equal(providerSession?.sessionId, 'session-rc2-history');
    button(tree, '私有记忆').props.onClick();
    assert.deepEqual(memoryClicks, ['chancellor'], 'passes member UUID to onOpenMemory even when agent comes from overview');

    host.unmountReact();
    assert.equal(convReleases, 1);
    assert.equal(facetCounts.get('session-rc2-history'), 0);
});
