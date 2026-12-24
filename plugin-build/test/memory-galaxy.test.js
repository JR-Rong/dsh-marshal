import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../client/src/20-memory.js', import.meta.url), 'utf8');

test('3D memory orbits stay in frame with legible labels and respect reduced motion', () => {
    const motion = { matches: true, addEventListener(_, fn) { this.update = fn; } };
    const frames = [], labels = [], nodes = [], listeners = {};
    const ctx = {
        setTransform() {}, clearRect() { nodes.length = labels.length = 0; },
        beginPath() {}, fill() {}, stroke() {},
        arc(x, y, r) { if (r > 2) nodes.push({ x, y, r }); },
        measureText(text) { return { width: text.length * 12 }; },
        fillText(text, x, y) { if (text.startsWith('记忆')) labels.push({ text, x, y, end: x + this.measureText(text).width }); },
    };
    const canvas = {
        clientWidth: 460, clientHeight: 510, style: {},
        getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }),
        addEventListener(type, fn) { listeners[type] = fn; },
    };
    const Galaxy = runInNewContext(source + '\nMemoryGalaxy', {
        React: { useRef: current => ({ current }), useMemo: fn => fn(), useEffect: fn => effects.push(fn) },
        h(_, props) { props.ref.current = canvas; },
        window: {
            getComputedStyle: () => ({ color: '#fff', getPropertyValue: () => '' }),
            matchMedia: query => query.includes('reduced-motion') ? motion : null,
        },
        requestAnimationFrame(fn) { return frames.push(fn); },
    });
    const effects = [];
    const entries = Array.from({ length: 420 }, (_, i) => ({
        id: String(i), title: '记忆' + i + '的超长标题'.repeat(18), kind: 'fact', importance: 0.8,
    }));
    Galaxy({ graph: { nodes: entries }, viewMode: '3d', selectedId: '0' });
    effects.forEach(fn => fn());
    const paint = () => {
        frames.shift()();
        assert.equal(frames.length, 0, 'no idle animation with reduced motion');
        assert.ok(nodes.length >= entries.length);
        for (const { x, y, r } of nodes) {
            assert.ok(x - r >= 0 && x + r <= canvas.clientWidth);
            assert.ok(y - r >= 0 && y + r <= canvas.clientHeight);
        }
        assert.ok(labels.some(label => label.text.startsWith('记忆0的')));
        for (const [index, a] of labels.entries()) {
            assert.ok(a.x >= 0 && a.end <= canvas.clientWidth);
            for (const b of labels.slice(index + 1)) {
                assert.ok(Math.abs(a.y - b.y) >= 16 || a.end < b.x || b.end < a.x);
            }
        }
    };
    paint();
    listeners.pointerdown({ button: 0, pointerId: 1, clientX: 100, clientY: 120 });
    for (const x of [290, 480, 670, 860]) {
        listeners.pointermove({ pointerId: 1, clientX: x, clientY: 210 });
        paint();
    }
    listeners.pointercancel({ pointerId: 1, type: 'pointercancel' });
    paint();
    motion.matches = false;
    motion.update();
    frames.shift()();
    assert.equal(frames.length, 1, 'restoring system animations resumes drift');
});
