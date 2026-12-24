    function MemoryGalaxy({ graph, selectedId, onSelect, paused, viewMode = '3d', focusKind = '', controlRef, onZoomChange }) {
      const canvasRef = React.useRef(null);
      const pausedRef = React.useRef(paused);
      pausedRef.current = paused;
      const cameraRef = React.useRef({ yaw: 0.35, pitch: -0.16, zoom: 1, panX: 0, panY: 0 });
      const selectRef = React.useRef(onSelect);
      selectRef.current = onSelect;
      const selectedRef = React.useRef(selectedId);
      selectedRef.current = selectedId;
      const modeRef = React.useRef(viewMode);
      modeRef.current = viewMode;
      const focusKindRef = React.useRef(focusKind);
      focusKindRef.current = focusKind;
      const zoomCbRef = React.useRef(onZoomChange);
      zoomCbRef.current = onZoomChange;
      const kinds = ['profile', 'decision', 'fact', 'episode', 'handoff', 'scene'];
      const layout = React.useMemo(() => {
        const rawNodes = (graph.nodes || []).slice(0, 420);
        const domains = new Set(rawNodes.map(node => node.scope));
        const hash = value => {
          let hVal = 2166136261;
          for (const character of value) hVal = Math.imul(hVal ^ character.codePointAt(0), 16777619);
          return hVal >>> 0;
        };
        if (rawNodes.length === 0) {
          return { nodes: [], edges: [], neighbors: new Map(), labelIds: new Set(), pinnedCount: 0, spanX: 360, spanY: 260 };
        }
        if (rawNodes.length === 1) {
          const only = { ...rawNodes[0], x2d: 0, y2d: 0, x: 0, y: 0, z: 0 };
          return { nodes: [only], edges: [], neighbors: new Map(), labelIds: new Set([only.id]), pinnedCount: only.pinned ? 1 : 0, spanX: 360, spanY: 260 };
        }
        const groupOrder = ['global', 'workspace', 'agent'];
        const buckets = new Map();
        for (const node of rawNodes) {
          const dIdx = Math.max(0, groupOrder.indexOf(node.scope));
          const kIdx = kinds.includes(node.kind) ? kinds.indexOf(node.kind) : kinds.length;
          const key = (domains.size > 1 ? dIdx + ':' : '') + kIdx;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(node);
        }
        const sortedKeys = [...buckets.keys()].sort();
        const total = rawNodes.length;
        const golden = 2.399963229728653;
        const placed = [];
        let cursorAngle = -Math.PI / 2;
        for (const key of sortedKeys) {
          const group = buckets.get(key).slice().sort((a, b) =>
            (Number(b.pinned) - Number(a.pinned)) || ((Number(b.importance) || 0) - (Number(a.importance) || 0)) || String(a.id).localeCompare(String(b.id)));
          const span = (group.length / total) * Math.PI * 2;
          const singleGroup = sortedKeys.length === 1;
          const pad = singleGroup ? 0 : Math.min(0.16, span * 0.12);
          for (let k = 0; k < group.length; k++) {
            const node = group[k];
            const seed = hash(String(node.id ?? k));
            let theta, r;
            if (singleGroup) {
              theta = k * golden + ((seed % 1000) / 1000) * 0.08;
              r = 92 * Math.sqrt(k + 0.7);
            } else {
              const u = ((k * 0.618033988749895) + ((seed % 997) / 997) * 0.14) % 1;
              theta = cursorAngle + pad * 0.5 + u * Math.max(0.06, span - pad);
              r = 58 + 90 * Math.sqrt((k + 0.6) * (Math.PI * 2 / Math.max(0.45, span))) * 0.56;
            }
            placed.push({
              ...node,
              _seed: seed,
              x2d: Math.cos(theta) * r * 1.36,
              y2d: Math.sin(theta) * r * 0.92,
            });
          }
          cursorAngle += span;
        }
        const byId = new Map(placed.map((n, i) => [n.id, i]));
        const ids = new Set(placed.map(n => n.id));
        const edges = (graph.edges || []).filter(edge => ids.has(edge.source) && ids.has(edge.target) && edge.source !== edge.target).slice(0, 1400);
        const neighbors = new Map();
        for (const edge of edges) {
          if (!neighbors.has(edge.source)) neighbors.set(edge.source, new Set());
          if (!neighbors.has(edge.target)) neighbors.set(edge.target, new Set());
          neighbors.get(edge.source).add(edge.target);
          neighbors.get(edge.target).add(edge.source);
        }
        const edgePairs = edges.map(e => [byId.get(e.source), byId.get(e.target)]).filter(p => p[0] !== undefined && p[1] !== undefined);
        const minRx = 152, minRy = 86;
        for (let iter = 0; iter < 26; iter++) {
          for (let eIdx = 0; eIdx < edgePairs.length; eIdx++) {
            const a = placed[edgePairs[eIdx][0]], b = placed[edgePairs[eIdx][1]];
            const dx = b.x2d - a.x2d, dy = b.y2d - a.y2d;
            const dist = Math.hypot(dx, dy) || 1;
            if (dist > 170) {
              const pull = (dist - 170) * 0.024 / dist;
              a.x2d += dx * pull; a.y2d += dy * pull;
              b.x2d -= dx * pull; b.y2d -= dy * pull;
            }
          }
          for (let i = 0; i < placed.length; i++) {
            const a = placed[i];
            for (let j = i + 1; j < placed.length; j++) {
              const b = placed[j];
              let dx = b.x2d - a.x2d, dy = b.y2d - a.y2d;
              if (dx === 0 && dy === 0) { dx = 0.5; dy = ((i + j) % 2 ? 0.5 : -0.5); }
              const nx = dx / minRx, ny = dy / minRy;
              const norm = Math.hypot(nx, ny) || 0.001;
              if (norm < 1) {
                const push = (1 - norm) * 0.44 / norm;
                const px = nx * minRx * push, py = ny * minRy * push;
                a.x2d -= px; a.y2d -= py;
                b.x2d += px; b.y2d += py;
              } else if (norm < 1.45) {
                const soft = (1.45 - norm) * 0.04 / norm;
                const px = nx * minRx * soft, py = ny * minRy * soft;
                a.x2d -= px; a.y2d -= py;
                b.y2d += py; b.x2d += px;
              }
            }
          }
        }
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, pinnedCount = 0;
        for (const n of placed) {
          if (n.x2d < minX) minX = n.x2d;
          if (n.x2d > maxX) maxX = n.x2d;
          if (n.y2d < minY) minY = n.y2d;
          if (n.y2d > maxY) maxY = n.y2d;
          if (n.pinned) pinnedCount++;
        }
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        const spanX = Math.max(360, (maxX - minX) + 180);
        const spanY = Math.max(260, (maxY - minY) + 120);
        // Give the 2D clusters depth, keeping every orbit inside a sphere smaller
        // than the focal length even when the graph has hundreds of entries.
        const outer = Math.max(1, ...placed.map(n => Math.hypot((n.x2d - cx) / 1.36, (n.y2d - cy) / 0.92)));
        const nodes = placed.map(({ _seed, ...node }) => {
          const x2d = node.x2d - cx, y2d = node.y2d - cy;
          const x = 300 * (x2d / 1.36) / outer, y = 300 * (y2d / 0.92) / outer;
          const depth = (hash('depth:' + _seed) / 0xffffffff - 0.5) * 1.6;
          const z = depth * Math.sqrt(Math.max(0, 300 ** 2 - x ** 2 - y ** 2));
          return { ...node, x2d, y2d, x, y, z };
        });
        const labelIds = new Set([...nodes]
          .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (Number(b.importance) || 0) - (Number(a.importance) || 0))
          .slice(0, Math.max(24, Math.ceil(nodes.length / 8))).map(node => node.id));
        return { nodes, edges, neighbors, labelIds, pinnedCount, spanX, spanY };
      }, [graph]);
      const layoutRef = React.useRef(layout);
      layoutRef.current = layout;
      const scheduleRef = React.useRef(null);
      React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return undefined;
        // MemoryPage supplies the user's pause/resume setting. Standalone canvases
        // follow the system preference until an explicit setting is provided.
        const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        const reducedMotion = typeof motionQuery?.matches === 'boolean' ? motionQuery : null;
        const colors = kinds.map(kind => mvMemoryKindLabel(kind)[1]);
        let seed = 9137;
        const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
        const stars = Array.from({ length: 640 }, () => ({
          x: random(), y: random(), r: 0.35 + random() ** 3, phase: random() * 2 * Math.PI,
        }));
        // Reuse one small sprite per kind instead of rebuilding hundreds of gradients every frame.
        const sprites = new Map();
        const starSprite = color => {
          if (sprites.has(color)) return sprites.get(color);
          const sprite = canvas.ownerDocument?.createElement('canvas');
          if (!sprite) return;
          sprite.width = sprite.height = 160;
          const paint = sprite.getContext('2d');
          if (!paint) return;
          const halo = paint.createRadialGradient(80, 80, 0, 80, 80, 80);
          halo.addColorStop(0, color);
          halo.addColorStop(0.24, color);
          halo.addColorStop(0.25, color + '65');
          halo.addColorStop(0.5, color + '1b');
          halo.addColorStop(1, color + '00');
          paint.fillStyle = halo;
          paint.fillRect(0, 0, 160, 160);
          const light = paint.createRadialGradient(74, 73, 0, 80, 80, 20);
          light.addColorStop(0, '#ffffffe0');
          light.addColorStop(0.62, color);
          light.addColorStop(1, color + 'bb');
          paint.fillStyle = light;
          paint.beginPath(); paint.arc(80, 80, 20, 0, Math.PI * 2); paint.fill();
          sprites.set(color, sprite);
          return sprite;
        };
        const camera = cameraRef.current;
        let width = 0, height = 0, pointerId = null;
        let rotY = camera.yaw;
        let drift = 1;
        let hover, dragging = false, moved = false, lastX, lastY, startX, startY;
        const ctx = canvas.getContext('2d');
        if (!ctx) return undefined;
        let raf = null;
        let disposed = false;
        const fit2dScale = (w, h) => {
          const cur = layoutRef.current;
          return Math.max(0.12, Math.min((w - 136) / (cur.spanX || 360), (h - 92) / (cur.spanY || 260), 1.3));
        };
        const toScreen = (node, w, h) => {
          if (modeRef.current === '2d') {
            const fit = fit2dScale(w, h);
            const ws = fit * camera.zoom;
            const dotScale = Math.min(1.38, Math.max(0.64, Math.pow(camera.zoom, 0.32) * 0.86));
            return {
              x: w / 2 + (camera.panX || 0) + (node.x2d || 0) * ws,
              y: h / 2 + (camera.panY || 0) + (node.y2d || 0) * ws,
              scale: dotScale,
              depth: 0,
            };
          }
          const cy = Math.cos(rotY), sy = Math.sin(rotY);
          const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
          const x = node.x * cy - node.z * sy;
          const z = node.x * sy + node.z * cy;
          const y = node.y * cp - z * sp;
          const depth = node.y * sp + z * cp;
          const perspective = 900 / (900 + depth);
          const areaH = Math.max(60, h - 96);
          const factor = perspective * camera.zoom / 750;
          return {
            x: w / 2 + x * Math.min(w, areaH * 2.1) * factor,
            y: h / 2 - 10 + y * Math.min(areaH, w * 1.55) * factor,
            scale: perspective * Math.sqrt(camera.zoom),
            depth,
          };
        };
        const estimateWidth = (str, bold) => {
          if (typeof ctx.measureText === 'function') {
            try { return ctx.measureText(str).width; } catch {}
          }
          let w = 0;
          for (const ch of str) w += ch.codePointAt(0) > 255 ? 11.5 : 6.6;
          return bold ? w * 1.06 : w;
        };
        const draw = () => {
          if (disposed) return false;
          const is2d = modeRef.current === '2d';
          const still = pausedRef.current ?? reducedMotion?.matches;
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          width = canvas.clientWidth || 600; height = canvas.clientHeight || 480;
          if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
            canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, width, height);
          const theme = window.getComputedStyle(canvas);
          const ink = theme.color;
          // Canvas needs the resolved colour, not a raw CSS light-dark() token.
          const surfaceBg = theme.backgroundColor;
          if (is2d && typeof ctx.createRadialGradient === 'function' && typeof ctx.fillRect === 'function') {
            try {
              const vignette = ctx.createRadialGradient(width / 2, height * 0.46, Math.min(width, height) * 0.12,
                width / 2, height / 2, Math.max(width, height) * 0.72);
              vignette.addColorStop(0, ink);
              vignette.addColorStop(1, 'transparent');
              ctx.globalAlpha = 0.035; ctx.fillStyle = vignette; ctx.fillRect(0, 0, width, height);
            } catch { /* A host colour the canvas cannot parse simply skips the wash. */ }
          }
          if (is2d && typeof ctx.fillRect === 'function') {
            const step = Math.max(28, Math.min(72, Math.round(38 * Math.pow(camera.zoom, 0.35))));
            const ox = (((width / 2 + (camera.panX || 0)) % step) + step) % step;
            const oy = (((height / 2 + (camera.panY || 0)) % step) + step) % step;
            ctx.globalAlpha = 0.09; ctx.fillStyle = ink;
            for (let gx = ox; gx < width; gx += step) {
              for (let gy = oy; gy < height; gy += step) ctx.fillRect(gx, gy, 1.3, 1.3);
            }
          } else {
            ctx.fillStyle = '#c5ddff';
            const count = Math.min(stars.length, Math.max(100, Math.round(width * height / 2100)));
            for (let i = 0; i < count; i++) {
              const star = stars[i];
              ctx.globalAlpha = 0.34 + 0.18 * Math.sin(rotY * 56 + star.phase);
              ctx.beginPath(); ctx.arc(star.x * width, star.y * height, star.r, 0, Math.PI * 2); ctx.fill();
            }
          }
          const { nodes, edges, neighbors, labelIds, pinnedCount } = layoutRef.current;
          if (!dragging && hover !== undefined && !nodes.some(node => node.id === hover)) {
            hover = undefined;
            canvas.style.cursor = 'grab';
          }
          if (!is2d) {
            const target = hover !== undefined || dragging ? 0 : 1;
            drift += (target - drift) * 0.09;
            if (Math.abs(drift - target) < 0.001) drift = target;
            if (!still) {
              if (drift === 1) rotY += 0.00028;
              else rotY += 0.00028 * drift;
            }
            camera.yaw = rotY;
          }
          const focusId = hover ?? selectedRef.current;
          const focusNeighbors = focusId && neighbors ? neighbors.get(focusId) : undefined;
          const kindFilter = focusKindRef.current;
          const projected = nodes.map(node => ({ node, ...toScreen(node, width, height) }));
          if (!is2d) projected.sort((a, b) => Number(a.node.id === focusId) - Number(b.node.id === focusId) || b.depth - a.depth);
          const points = new Map(projected.map(entry => [entry.node.id, entry]));
          if (typeof ctx.moveTo === 'function' && typeof ctx.stroke === 'function') {
            const dense = edges.length > 90;
            for (const edge of edges) {
              const a = points.get(edge.source), b = points.get(edge.target);
              if (!a || !b) continue;
              const isFocusEdge = focusId !== undefined && focusId !== null && (edge.source === focusId || edge.target === focusId);
              if (is2d) {
                ctx.lineWidth = isFocusEdge ? 1.6 : 0.8;
                ctx.globalAlpha = isFocusEdge ? 0.58 : (focusId ? 0.035 : (dense ? 0.065 : 0.14));
              } else {
                const depth = 1 - (a.depth + b.depth) / 900;
                ctx.lineWidth = isFocusEdge ? 1.25 : 0.85;
                ctx.globalAlpha = isFocusEdge ? 0.75 : (focusId ? 0.055 : dense ? 0.105 : 0.25) * depth;
              }
              ctx.strokeStyle = isFocusEdge ? colors[1] : is2d ? ink : edge.relation === 'session' ? '#7bb8ff' : '#b8a5ff';
              ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
            }
          }
          const sparsePinned = (pinnedCount || 0) <= 12;
          const density = Math.max(0.45, Math.min(1.08, Math.sqrt(width * height / Math.max(1, nodes.length)) / 88));
          const entryRadii = new Map();
          for (const entry of projected) {
            const node = entry.node;
            const base = is2d
              ? (4.2 + Math.sqrt(Math.max(0.05, Number(node.importance) || 0.5)) * 4.6 + Math.min(2.4, Math.log1p(Math.max(0, Number(node.accessCount) || 0)) * 0.9))
              : (2.3 + Math.sqrt(Math.max(0.01, Number(node.importance) || 0)) * 4.5 + Math.log1p(Math.max(0, Number(node.accessCount) || 0)) * 0.7);
            const radius = is2d ? Math.max(3.8, base * entry.scale)
              : Math.max(2.3, Math.min(16, base * density * entry.scale));
            entryRadii.set(node.id, radius);
            const clarityAlpha = node.clarity === 'fuzzy' ? 0.55 : node.clarity === 'trace' ? 0.34 : node.clarity === 'clear' ? 0.88 : 1;
            let alpha = is2d ? clarityAlpha : Math.min(1, 0.86 - entry.depth / 640) * clarityAlpha;
            const active = focusId === node.id;
            const isNeighbor = Boolean(focusNeighbors?.has(node.id));
            if (kindFilter && node.kind !== kindFilter && !active) alpha *= 0.2;
            else if (focusId && !active && !isNeighbor) alpha *= is2d ? 0.48 : 0.6;
            const color = colors[kinds.indexOf(node.kind)] || '#8b93a1';
            if (!is2d) {
              if (active) alpha = 1;
              const sprite = starSprite(color);
              if (sprite) {
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, entry.x - radius * 4, entry.y - radius * 4, radius * 8, radius * 8);
              } else {
                ctx.globalAlpha = alpha; ctx.fillStyle = color;
                ctx.beginPath(); ctx.arc(entry.x, entry.y, radius, 0, Math.PI * 2); ctx.fill();
              }
              if ((active || selectedRef.current === node.id || (sparsePinned && node.pinned)) && ctx.stroke) {
                ctx.globalAlpha = active ? 1 : alpha;
                ctx.strokeStyle = node.pinned && !active && selectedRef.current !== node.id ? '#ffdc96' : '#f5faff';
                ctx.lineWidth = active ? 1.6 : 1.2;
                ctx.beginPath(); ctx.arc(entry.x, entry.y, radius + (active ? 5 : 3), 0, Math.PI * 2); ctx.stroke();
              }
              continue;
            }
            if ((active || isNeighbor || (sparsePinned && node.pinned)) && typeof ctx.createRadialGradient === 'function' && radius > 3) {
              try {
                const haloR = active ? radius * 3.2 : radius * 2.3;
                const halo = ctx.createRadialGradient(entry.x, entry.y, radius * 0.5, entry.x, entry.y, haloR);
                halo.addColorStop(0, color);
                halo.addColorStop(1, 'transparent');
                ctx.globalAlpha = Math.min(0.45, alpha * (active ? 0.55 : 0.34)); ctx.fillStyle = halo;
                ctx.beginPath(); ctx.arc(entry.x, entry.y, haloR, 0, Math.PI * 2); ctx.fill();
              } catch { /* Unparsable host colour: fall back to the solid node. */ }
            }
            if ((selectedRef.current === node.id || active || (sparsePinned && node.pinned)) && typeof ctx.stroke === 'function') {
              ctx.globalAlpha = active ? 0.95 : 0.8; ctx.strokeStyle = ink; ctx.lineWidth = active ? 1.8 : 1.2;
              ctx.beginPath(); ctx.arc(entry.x, entry.y, radius + 3.5, 0, Math.PI * 2); ctx.stroke();
            }
            ctx.globalAlpha = alpha; ctx.fillStyle = color;
            ctx.beginPath(); ctx.arc(entry.x, entry.y, radius, 0, Math.PI * 2); ctx.fill();
          }
          const boxes = is2d ? [] : projected.map(({ node, x, y }) => {
            const r = entryRadii.get(node.id) + 2;
            return { owner: node.id, x0: x - r, y0: y - r, x1: x + r, y1: y + r };
          });
          if (is2d && focusId) {
            const fp = points.get(focusId);
            if (fp) {
              const fr = (entryRadii.get(focusId) || 6) + 3;
              boxes.push({ owner: focusId, x0: fp.x - fr, y0: fp.y - fr, x1: fp.x + fr, y1: fp.y + fr });
            }
          }
          const candidates = projected.slice().sort((a, b) => {
            const aAct = focusId === a.node.id ? 1 : 0, bAct = focusId === b.node.id ? 1 : 0;
            if (aAct !== bAct) return bAct - aAct;
            const aNei = focusNeighbors?.has(a.node.id) ? 1 : 0, bNei = focusNeighbors?.has(b.node.id) ? 1 : 0;
            if (aNei !== bNei) return bNei - aNei;
            if (kindFilter) {
              const aK = a.node.kind === kindFilter ? 1 : 0, bK = b.node.kind === kindFilter ? 1 : 0;
              if (aK !== bK) return bK - aK;
            }
            const aLab = labelIds.has(a.node.id) ? 1 : 0, bLab = labelIds.has(b.node.id) ? 1 : 0;
            if (aLab !== bLab) return bLab - aLab;
            return ((Number(b.node.importance) || 0) - (Number(a.node.importance) || 0));
          });
          const collides = (x0, y0, x1, y1, selfId) => {
            for (let i = 0; i < boxes.length; i++) {
              const b = boxes[i];
              if (b.owner === selfId) continue;
              if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) return true;
            }
            return false;
          };
          const topSafeY = is2d ? 46 : 40;
          const bottomSafeY = height - (canvas.parentElement?.querySelector?.('.mv-memory-hud') ? 56 : 22);
          const labelLimit = is2d ? Infinity : Math.max(4, Math.min(16, Math.round(width * height / 58000)));
          let shown = 0;
          for (const entry of candidates) {
            const node = entry.node;
            const active = focusId === node.id;
            const isNeighbor = Boolean(focusNeighbors?.has(node.id));
            if (shown >= labelLimit) break;
            // High-priority labels can all be blocked in the centre of a dense graph.
            // Let peripheral nodes fill a few open positions in that case.
            if (!is2d && !active && !isNeighbor && !labelIds.has(node.id)) {
              if (shown >= 4) break;
              if (Math.abs(entry.x - width / 2) < width * 0.23 && Math.abs(entry.y - height / 2) < height * 0.2) continue;
            }
            if (kindFilter && node.kind !== kindFilter && !active) continue;
            if (entry.x < 12 || entry.x > width - 12 || entry.y < topSafeY || entry.y > height - 28) continue;
            const rawTitle = String(node.title || '').trim();
            if (!rawTitle) continue;
            const maxChars = active ? 46 : (camera.zoom >= 3.2 ? 32 : (camera.zoom >= 2.0 ? 22 : (nodes.length > 60 ? 16 : 22)));
            const chars = Array.from(rawTitle.slice(0, maxChars * 2 + 1));
            let label = chars.length > maxChars ? chars.slice(0, maxChars - 1).join('') + '…' : rawTitle;
            ctx.font = active ? '600 13px system-ui' : is2d ? '11.5px sans-serif' : '500 12px system-ui';
            let tw = estimateWidth(label, active);
            if (tw > width - 36) {
              let take = Math.min(chars.length, maxChars);
              while (take > 1 && tw > width - 36) {
                label = chars.slice(0, --take).join('') + '…';
                tw = estimateWidth(label, active);
              }
            }
            const r = (entryRadii.get(node.id) || 5) + (active ? 5 : 0);
            const midX = Math.max(10, Math.min(width - 14 - tw, entry.x - tw / 2));
            const anchors = [
              [entry.x + r + 6, entry.y + 4],
              [entry.x - r - 6 - tw, entry.y + 4],
              [midX, entry.y + r + 14],
              [midX, entry.y - r - 6],
            ];
            let picked = null;
            for (let aIdx = 0; aIdx < anchors.length; aIdx++) {
              const ax = anchors[aIdx][0], ay = anchors[aIdx][1];
              if (ax < 8 || ax + tw + 8 > width - 6 || ay - 12 < topSafeY - 8 || ay + 6 > bottomSafeY) continue;
              const cx0 = ax - 5, cy0 = ay - 12, cx1 = ax + tw + 7, cy1 = ay + 5;
              if (active || !collides(cx0, cy0, cx1, cy1, node.id)) {
                picked = [ax, ay, cx0, cy0, cx1, cy1];
                break;
              }
            }
            if (!picked) continue;
            shown++;
            const lx = picked[0], ly = picked[1], bx0 = picked[2], by0 = picked[3], bx1 = picked[4], by1 = picked[5];
            if (is2d) boxes.push({ owner: node.id, x0: entry.x - r - 2, y0: entry.y - r - 2, x1: entry.x + r + 2, y1: entry.y + r + 2 });
            boxes.push({ owner: null, x0: bx0 - 6, y0: by0 - 4, x1: bx1 + 6, y1: by1 + 4 });
            if (ctx.strokeText) {
              ctx.globalAlpha = 0.9;
              ctx.strokeStyle = is2d ? surfaceBg : '#080f22';
              ctx.lineJoin = 'round'; ctx.lineWidth = 4;
              ctx.strokeText(label, lx, ly);
            }
            ctx.globalAlpha = active ? 1 : (isNeighbor ? 0.92 : (focusId ? 0.68 : 0.9));
            ctx.fillStyle = ink;
            ctx.fillText(label, lx, ly);
          }
          ctx.globalAlpha = 0.76;
          ctx.fillStyle = ink; ctx.font = '12px sans-serif';
          const hint = is2d ? '2D 平面图谱 · 拖拽平移 · 滚轮放大展开更多标题 · 点击节点查看记忆' : '拖拽旋转 · 滚轮缩放 · 点击查看记忆';
          ctx.fillText(estimateWidth(hint) <= width - 32 ? hint : (is2d ? '2D 平面图谱 · 拖拽平移' : '拖拽旋转 · 滚轮缩放'), 16, 24);
          ctx.globalAlpha = 1;
          if (is2d) return false;
          return !still && nodes.length > 0 && ((hover === undefined && !dragging) || drift > 0.001);
        };
        const schedule = () => {
          if (disposed || raf !== null) return;
          raf = requestAnimationFrame(() => {
            raf = null;
            if (draw()) schedule();
          });
        };
        const hit = event => {
          const rect = canvas.getBoundingClientRect();
          let best, distance = modeRef.current === '2d' ? 20 : 18;
          for (const node of layoutRef.current.nodes) {
            const p = toScreen(node, width, height);
            const d = Math.hypot(p.x - (event.clientX - rect.left), p.y - (event.clientY - rect.top));
            if (d < distance) { best = node; distance = d; }
          }
          return best;
        };
        const notifyZoom = () => { zoomCbRef.current?.(Math.round(camera.zoom * 100)); };
        if (controlRef) {
          controlRef.current = {
            zoomBy(factor) {
              const prev = camera.zoom;
              const next = Math.max(0.25, Math.min(modeRef.current === '2d' ? 5.5 : 2.8, prev * factor));
              if (modeRef.current === '2d') {
                const ratio = next / prev;
                camera.panX = (camera.panX || 0) * ratio;
                camera.panY = (camera.panY || 0) * ratio;
              }
              camera.zoom = next;
              notifyZoom();
              schedule();
            },
            reset() {
              camera.zoom = 1; camera.panX = 0; camera.panY = 0;
              rotY = camera.yaw = 0.35; camera.pitch = -0.16;
              notifyZoom();
              schedule();
            },
            centerOn(nodeId) {
              if (modeRef.current !== '2d' || !nodeId) { schedule(); return; }
              const target = layoutRef.current.nodes.find(n => n.id === nodeId);
              if (!target) return;
              const w = canvas.clientWidth || width || 600, h = canvas.clientHeight || height || 480;
              const fit = fit2dScale(w, h);
              if (camera.zoom < 1.35 && layoutRef.current.nodes.length > 45) camera.zoom = 1.5;
              const ws = fit * camera.zoom;
              camera.panX = -(target.x2d || 0) * ws;
              camera.panY = -(target.y2d || 0) * ws;
              notifyZoom();
              schedule();
            },
          };
        }
        const onPointerDown = event => {
          if (pointerId !== null || event.button !== 0) return;
          pointerId = event.pointerId; dragging = true; moved = false;
          startX = lastX = event.clientX; startY = lastY = event.clientY;
          canvas.setPointerCapture?.(pointerId); canvas.style.cursor = 'grabbing';
          schedule();
        };
        const onPointerMove = event => {
          schedule();
          if (dragging) {
            if (event.pointerId !== pointerId) return;
            moved ||= Math.hypot(event.clientX - startX, event.clientY - startY) > 3;
            if (!moved) return;
            if (modeRef.current === '2d') {
              camera.panX = (camera.panX || 0) + (event.clientX - lastX);
              camera.panY = (camera.panY || 0) + (event.clientY - lastY);
            } else {
              rotY += (event.clientX - lastX) * 0.008;
              camera.yaw = rotY;
              camera.pitch = Math.max(-1.2, Math.min(1.2, camera.pitch + (event.clientY - lastY) * 0.008));
            }
            lastX = event.clientX; lastY = event.clientY;
          } else {
            hover = hit(event)?.id;
            canvas.style.cursor = hover === undefined ? 'grab' : 'pointer';
          }
        };
        const finishPointer = event => {
          if (!dragging || event.pointerId !== pointerId) return;
          pointerId = null; dragging = false;
          const node = event.type === 'pointerup' ? hit(event) : undefined;
          hover = event.pointerType === 'touch' ? undefined : node?.id;
          canvas.style.cursor = hover === undefined ? 'grab' : 'pointer';
          schedule();
          if (!moved && node) selectRef.current?.(node);
        };
        const onPointerLeave = () => { hover = undefined; if (!dragging) canvas.style.cursor = 'grab'; schedule(); };
        const onWheel = event => {
          event.preventDefault();
          const prev = camera.zoom;
          const maxZ = modeRef.current === '2d' ? 5.5 : 2.8;
          const minZ = modeRef.current === '2d' ? 0.25 : 0.35;
          const next = Math.max(minZ, Math.min(maxZ, prev * (event.deltaY > 0 ? 0.9 : 1.11)));
          if (modeRef.current === '2d') {
            const rect = canvas.getBoundingClientRect();
            const mx = event.clientX - rect.left - (width || canvas.clientWidth || 600) / 2;
            const my = event.clientY - rect.top - (height || canvas.clientHeight || 480) / 2;
            const ratio = next / prev;
            camera.panX = mx - (mx - (camera.panX || 0)) * ratio;
            camera.panY = my - (my - (camera.panY || 0)) * ratio;
          }
          camera.zoom = next;
          notifyZoom();
          schedule();
        };
        const listeners = { pointerdown: onPointerDown, pointermove: onPointerMove, pointerup: finishPointer,
          pointercancel: finishPointer, lostpointercapture: finishPointer, pointerleave: onPointerLeave, wheel: onWheel };
        for (const [type, listener] of Object.entries(listeners)) canvas.addEventListener(type, listener, type === 'wheel' ? { passive: false } : undefined);
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
        observer?.observe(canvas);
        const colorScheme = window.matchMedia?.('(prefers-color-scheme: dark)');
        colorScheme?.addEventListener?.('change', schedule);
        reducedMotion?.addEventListener?.('change', schedule);
        const themeObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(schedule) : null;
        for (let parent = canvas.parentElement; parent; parent = parent.parentElement) {
          themeObserver?.observe(parent, { attributes: true, attributeFilter: [
            'class', 'style', 'data-theme', 'data-ds-dark-theme', 'data-ds-light-theme', 'data-ds-theme-source',
          ] });
        }
        scheduleRef.current = schedule;
        schedule();
        return () => {
          disposed = true;
          scheduleRef.current = null;
          if (controlRef) controlRef.current = null;
          if (raf !== null) cancelAnimationFrame(raf);
          observer?.disconnect();
          themeObserver?.disconnect();
          colorScheme?.removeEventListener?.('change', schedule);
          reducedMotion?.removeEventListener?.('change', schedule);
          for (const [type, listener] of Object.entries(listeners)) canvas.removeEventListener(type, listener);
          if (pointerId !== null && canvas.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture?.(pointerId);
          canvas.style.cursor = 'grab';
        };
      }, []);
      React.useEffect(() => { scheduleRef.current?.(); }, [graph, selectedId, paused, viewMode, focusKind]);
      const backdrop = viewMode === '2d'
        ? { background: 'var(--dsw-alias-marshal-surface)' }
        : { color: '#e8efff', background: 'radial-gradient(ellipse at 28% 33%, #173b673e, transparent 56%), radial-gradient(ellipse at 73% 63%, #3f2b7233, transparent 55%), radial-gradient(ellipse at center, #111c33, #050811)' };
      return h('canvas', { ref: canvasRef, 'aria-label': viewMode === '2d' ? '2D 记忆图谱' : '3D 记忆星系', role: 'img',
        style: { width: '100%', height: '100%', display: 'block', borderRadius: 14, ...backdrop, cursor: 'grab', touchAction: 'none' } });
    }

    const MV_MEMORY_SCOPES = { global: ['全局', '#4e93e8'], agent: ['智能体私有', '#2ea36a'], workspace: ['工作区共享', '#d08a2a'] };
    const MV_MEMORY_KINDS = { profile: ['偏好', '#f6c35c'], decision: ['决策', '#5aa7ff'], fact: ['事实', '#4fd1c5'],
      episode: ['片段', '#b18cff'], handoff: ['交接', '#ff9f5a'], scene: ['场景', '#7bd88f'] };
    const mvMemoryScopeLabel = scope => (MV_MEMORY_SCOPES[scope] ?? [scope || '记忆', '#8b93a1']);
    const mvMemoryKindLabel = kind => (MV_MEMORY_KINDS[kind] ?? [kind || '记忆', '#8b93a1']);
    const mvMemoryClarity = clarity => ({ vivid: '清晰', clear: '清楚', fuzzy: '模糊', trace: '只剩印象' }[clarity] || clarity || '清晰');
    function mvMemoryChip(label, color, key, solid = false) {
      return h('span', { className: 'mv-tone-chip', key, 'data-solid': solid ? 'true' : undefined,
        style: { '--mv-tone': color } }, label);
    }

    function MemoryPage({ initialAgentId = '', initialLayer = '', mvOpenDirect, closeMemorySidebar } = {}) {
      const [layer, setLayer] = React.useState(() => (initialLayer === 'agent' || initialLayer === 'workspace' || initialLayer === 'global') ? initialLayer : (initialAgentId ? 'agent' : 'global'));
      const [library, setLibrary] = React.useState(null);
      const [extraWorkspaces, setExtraWorkspaces] = React.useState([]);
      const [agentId, setAgentId] = React.useState(initialAgentId || '');
      const [workspaceId, setWorkspaceId] = React.useState('');
      const [loadedGraph, setGraph] = React.useState(null);
      const [paused, setPaused] = React.useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false);
      const [fullCanvas, setFullCanvas] = React.useState(false);
      const closeSidebar = () => {
        try { void Promise.resolve(closeMemorySidebar?.()).catch(() => {}); } catch { /* optional host service */ }
      };
      React.useEffect(closeSidebar, []);
      const [privateBackend, setPrivateBackend] = React.useState('');
      const [allowTaskRecall, setAllowTaskRecall] = React.useState(false);
      const [selected, setSelected] = React.useState(null);
      const [detailConflict, setDetailConflict] = React.useState(null);
      const [detailLoading, setDetailLoading] = React.useState(false);
      const [error, setError] = React.useState('');
      const [query, setQuery] = React.useState('');
      const [results, setResults] = React.useState(null);
      const [formOpen, setFormOpen] = React.useState(false);
      const [title, setTitle] = React.useState('');
      const [text, setText] = React.useState('');
      const [scope, setScope] = React.useState(layer);
      const [busy, setBusy] = React.useState(false);
      const [syncNotice, setSyncNotice] = React.useState('');
      const [settings, setSettings] = React.useState(null);
      const [health, setHealth] = React.useState(null);
      const [settingsOpen, setSettingsOpen] = React.useState(false);
      const [proposals, setProposals] = React.useState([]);
      const [approvalNotice, setApprovalNotice] = React.useState('');
      const [drafts, setDrafts] = React.useState({});
      const [globalVisibility, setGlobalVisibility] = React.useState('no-group');
      const [editText, setEditText] = React.useState('');
      const [editVisibility, setEditVisibility] = React.useState('no-group');

      React.useEffect(() => {
        if (initialLayer === 'agent' || initialLayer === 'workspace' || initialLayer === 'global') {
          setLayer(initialLayer);
          setScope(initialLayer);
        } else if (initialAgentId) {
          setLayer('agent');
          setScope('agent');
        }
        if (initialAgentId) setAgentId(initialAgentId);
      }, [initialAgentId, initialLayer]);

      const [cue, setCue] = React.useState('');
      const agents = library?.agents ?? [];
      const realWorkspaces = React.useMemo(() => {
        const map = new Map();
        for (const ws of [...(library?.workspaces ?? []), ...extraWorkspaces]) {
          if (!ws || !ws.id || isPseudoAgentWorkspace(ws)) continue;
          if (!map.has(ws.id)) map.set(ws.id, { id: ws.id, label: ws.title || ws.name || ws.path || ws.id, path: ws.path || '' });
        }
        return [...map.values()];
      }, [library, extraWorkspaces]);

      React.useEffect(() => {
        setScope(layer);
      }, [layer]);

      React.useEffect(() => {
        if (layer === 'workspace' && !workspaceId && realWorkspaces.length > 0) {
          setWorkspaceId(realWorkspaces[0].id);
        }
      }, [layer, workspaceId, realWorkspaces]);

      const activeAgentId = layer === 'agent' ? agentId : '';
      const mvDirectAgent = agents.find(row => row.id === activeAgentId);
      const activeWorkspaceId = layer === 'workspace' ? workspaceId : '';
      const domains = (fullCanvas ? ['global', 'workspace', 'agent'] : [layer]).filter(domain =>
        domain === 'global' || (domain === 'agent' ? agentId : workspaceId));
      const view = JSON.stringify([layer, fullCanvas, fullCanvas ? agentId : activeAgentId, fullCanvas ? workspaceId : activeWorkspaceId]);
      const currentView = React.useRef(view);
      currentView.current = view;
      const graph = React.useMemo(() => loadedGraph?.view === view ? loadedGraph : { nodes: [], edges: [] }, [loadedGraph, view]);
      const searchActive = results?.view === view;
      const visibleResults = searchActive ? results.items : null;
      const visibleGraph = React.useMemo(() => {
        if (visibleResults === null) return graph;
        const ids = new Set(visibleResults.map(item => item.id));
        return { nodes: visibleResults, edges: graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) };
      }, [graph, visibleResults]);
      const [viewMode, setViewMode] = React.useState('2d');
      const [listOpen, setListOpen] = React.useState(true);
      const [focusKind, setFocusKind] = React.useState('');
      const [zoomPct, setZoomPct] = React.useState(100);
      const galaxyCtrlRef = React.useRef(null);
      React.useEffect(() => {
        setFocusKind('');
        galaxyCtrlRef.current?.reset();
      }, [view]);
      const kindSummary = React.useMemo(() => {
        const counts = new Map();
        for (const node of visibleGraph.nodes || []) {
          const k = node.kind || 'fact';
          counts.set(k, (counts.get(k) || 0) + 1);
        }
        const order = ['profile', 'decision', 'fact', 'episode', 'handoff', 'scene'];
        return [...counts.entries()]
          .sort((a, b) => (order.indexOf(a[0]) === -1 ? 99 : order.indexOf(a[0])) - (order.indexOf(b[0]) === -1 ? 99 : order.indexOf(b[0])))
          .map(([kind, count]) => ({ kind, count, label: mvMemoryKindLabel(kind)[0], color: mvMemoryKindLabel(kind)[1] }));
      }, [visibleGraph.nodes]);
      const directoryNodes = React.useMemo(() => {
        const base = focusKind ? (visibleGraph.nodes || []).filter(n => (n.kind || 'fact') === focusKind) : (visibleGraph.nodes || []);
        return base.slice().sort((a, b) =>
          (Number(b.pinned) - Number(a.pinned)) || ((Number(b.importance) || 0) - (Number(a.importance) || 0)));
      }, [visibleGraph.nodes, focusKind]);
      const lifetime = React.useRef(null);
      const refreshRef = React.useRef(null);
      const detailSelection = React.useRef(0);
      const [detailCheck, setDetailCheck] = React.useState(null);
      const checkingDetail = React.useRef(null);
      const requiredEventSeq = React.useRef(0);
      const verifiedEventSeq = React.useRef(0);
      const detailVerifyFailed = React.useRef(false);
      const verifyLatestDetail = React.useRef(null);
      const detailVerified = () => !checkingDetail.current && !detailVerifyFailed.current
        && verifiedEventSeq.current >= requiredEventSeq.current;
      const savingDetail = React.useRef(false);
      const [saving, setSaving] = React.useState(false);
      const conflictRef = React.useRef(null);
      const updateConflict = conflict => {
        conflictRef.current = conflict;
        setDetailConflict(conflict);
      };
      const searchRequest = React.useRef(null);
      const requestMemory = async (path, body, signal = lifetime.current?.signal, beforeSend) => {
        if (!signal) throw new DOMException('Memory view is not mounted', 'AbortError');
        const data = await fetchJson(path, body, true, signal, beforeSend);
        signal.throwIfAborted();
        return data;
      };
      const submittedQuery = React.useRef('');
      const refresh = () => {
        // Even an initial read with no loaded body can be invalidated.
        if (selectedRef.current?.id) {
          requiredEventSeq.current++;
          void verifyLatestDetail.current();
        }
        return refreshRef.current?.request();
      };
      const selectedRef = React.useRef(selected);
      const editTextRef = React.useRef(editText);
      const editVisibilityRef = React.useRef(editVisibility);
      selectedRef.current = selected;
      editTextRef.current = editText;
      editVisibilityRef.current = editVisibility;
      const replaceDetail = item => {
        selectedRef.current = item;
        editTextRef.current = item?.content || '';
        editVisibilityRef.current = item?.visibility === 'all' ? 'all' : 'no-group';
        setSelected(item);
        setEditText(editTextRef.current);
        setEditVisibility(editVisibilityRef.current);
        updateConflict(null);
      };

      const load = async signal => {
        const [libRes, wsRes] = await Promise.allSettled([
          loadAgentLibrary(signal),
          requestMemory('marshal/task-rooms/workspaces', undefined, signal),
        ]);
        if (signal.aborted) return;
        const data = libRes.status === 'fulfilled' ? libRes.value : null;
        const wsData = wsRes.status === 'fulfilled' ? wsRes.value : { workspaces: [] };
        if (data) setLibrary(data);
        setExtraWorkspaces(Array.isArray(wsData?.workspaces) ? wsData.workspaces : []);
        if (data?.agents?.length) setAgentId(current => current || data.agents[0].id || '');
        const firstReal = [...(data?.workspaces || []), ...(wsData?.workspaces || [])].find(ws => ws && ws.id && !isPseudoAgentWorkspace(ws));
        if (firstReal) setWorkspaceId(current => current || firstReal.id);
        if (libRes.status === 'rejected' && wsRes.status === 'rejected') {
          setError(friendlyError(libRes.reason, '记忆'));
        }
      };

      const buildScopeQuery = domain => {
        const params = new URLSearchParams({ scope: domain });
        if (domain === 'agent') params.set('agentId', agentId);
        if (domain === 'workspace') params.set('workspaceId', workspaceId);
        return '?' + params;
      };

      const refreshSelectedDetail = async () => {
        const current = selectedRef.current;
        if (!lifetime.current || !current?.id || savingDetail.current || checkingDetail.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        const seq = requiredEventSeq.current;
        const selection = detailSelection.current;
        const check = { controller };
        checkingDetail.current = check;
        setDetailCheck(check);
        // Ignore responses superseded by another selection or a saved version.
        const isCurrent = () => !signal.aborted && currentView.current === view
          && detailSelection.current === selection && selectedRef.current === current && requiredEventSeq.current === seq;
        try {
          let data;
          try {
            data = await requestMemory('marshal/memory/get' + buildScopeQuery(current.scope) + '&id=' + encodeURIComponent(current.id), undefined, signal);
          } catch (error) {
            if (!isCurrent()) return;
            if (error.status !== 404) {
              // Do not unlock a potentially stale save until a retry can verify the remote version.
              detailVerifyFailed.current = true;
              setError(friendlyError(error, '核验记忆版本（请刷新后重试保存）'));
              return;
            }
            data = { item: null };
          }
          if (!isCurrent()) return;
          verifiedEventSeq.current = seq;
          detailVerifyFailed.current = false;
          const isDirty = current.scope === 'global' && (editTextRef.current !== (current.content || '') || editVisibilityRef.current !== (current.visibility === 'all' ? 'all' : 'no-group'));
          const remoteItem = data.item || null;
          const matchesDraft = Boolean(remoteItem && current.scope === 'global'
            && editTextRef.current === (remoteItem.content || '')
            && editVisibilityRef.current === (remoteItem.visibility === 'all' ? 'all' : 'no-group'));
          if (!isDirty || matchesDraft) replaceDetail(remoteItem);
          else if (!remoteItem || remoteItem.content !== current.content || remoteItem.title !== current.title || remoteItem.visibility !== current.visibility) {
            updateConflict({ remoteItem, deleted: !remoteItem, verifiedSeq: seq });
          } else updateConflict(null);
        } finally {
          if (checkingDetail.current === check) {
            checkingDetail.current = null;
            if (lifetime.current && !signal.aborted) {
              setDetailCheck(null);
              // Only the newest invalidation can commit; coalesce any queued ones.
              if (requiredEventSeq.current > seq || currentView.current !== view) void verifyLatestDetail.current();
              else setDetailLoading(false);
            }
          }
        }
      };
      verifyLatestDetail.current = refreshSelectedDetail;

      const loadGraph = async signal => {
        const [graphs, nextHealth] = await Promise.all([
          Promise.allSettled(domains.map(async domain => ({
            domain, data: await requestMemory('marshal/memory/graph' + buildScopeQuery(domain), undefined, signal),
          }))),
          domains.includes(layer) ? requestMemory('marshal/memory/health' + buildScopeQuery(layer), undefined, signal).catch(() => null) : null,
        ]);
        if (signal.aborted || currentView.current !== view) return;
        const nodes = [], edges = new Map();
        let backend = '';
        for (const result of graphs) {
          if (result.status !== 'fulfilled') continue;
          const { domain, data } = result.value;
          const scoped = (data.graph?.nodes || []).filter(node => node.scope === domain);
          // Reserve space on the canvas for each domain.
          nodes.push(...(fullCanvas ? scoped.slice(0, 140) : scoped));
          for (const edge of data.graph?.edges || []) edges.set(JSON.stringify([edge.source, edge.target]), edge);
          if (domain === layer && domain !== 'global') backend = data.privateBackend ?? '';
        }
        const ids = new Set(nodes.map(node => node.id));
        setGraph({ view, nodes, edges: [...edges.values()].filter(edge => ids.has(edge.source) && ids.has(edge.target)) });
        setPrivateBackend(backend);
        setHealth(nextHealth);
        const failure = graphs.find(result => result.status === 'rejected');
        if (failure) setError(friendlyError(failure.reason, '记忆'));
      };

      const loadProposals = async signal => {
        try {
          const data = await requestMemory('marshal/memory/proposals', undefined, signal);
          const items = data.proposals || [];
          setProposals(items);
          setDrafts(current => {
            const next = { ...current };
            for (const item of items) {
              if (next[item.id] === undefined) next[item.id] = { title: item.title, text: item.content, visibility: item.visibility === 'all' ? 'all' : 'no-group' };
            }
            return next;
          });
        }
        catch (error) {
          if (signal.aborted) return;
          setProposals([]);
          if (error && (error.code === 'sign-in-to-approve' || String(error.message || '').includes('sign-in-to-approve')))
            setApprovalNotice('请先登录机主账号后再审批全局记忆');
        }
      };

      React.useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        void load(controller.signal);
        void requestMemory('marshal/memory/settings/get', undefined, controller.signal).then(setSettings).catch(() => {});
        return () => {
          lifetime.current = null;
          controller.abort();
          checkingDetail.current?.controller.abort();
        };
      }, []);
      // Catalog defaults change the loading key without changing the user's selection.
      React.useEffect(() => {
        void selectMemory(null);
      }, [layer, fullCanvas, initialAgentId]);
      React.useEffect(() => {
        const visible = createVisibleMarshalRefresh(signal => {
          setError('');
          return Promise.all([
            loadGraph(signal), loadProposals(signal),
            submittedQuery.current && !searchRequest.current ? search(submittedQuery.current, signal) : null,
          ]);
        });
        refreshRef.current = visible;
        const unsubscribe = subscribeMarshalEvents(['ready', 'memory.changed', 'incidents.changed'], () => { void refresh(); });
        void visible.request();
        return () => {
          refreshRef.current = null;
          unsubscribe();
          visible.dispose();
          searchRequest.current?.abort();
          searchRequest.current = null;
        };
      }, [view]);

      const search = async (value, refreshSignal) => {
        searchRequest.current?.abort();
        if (value.trim() === '') { searchRequest.current = null; submittedQuery.current = ''; setResults(null); return; }
        const controller = new AbortController();
        searchRequest.current = controller;
        const signal = refreshSignal ? AbortSignal.any([refreshSignal, controller.signal]) : controller.signal;
        const reads = await Promise.allSettled(domains.map(async domain => {
          const data = await requestMemory('marshal/memory/list' + buildScopeQuery(domain) + '&query=' + encodeURIComponent(value.trim()), undefined, signal);
          const scoped = (data.items || []).filter(item => item.scope === domain);
          return fullCanvas ? scoped.slice(0, 140) : scoped;
        }));
        if (searchRequest.current === controller) searchRequest.current = null;
        if (signal.aborted || currentView.current !== view) return;
        const failure = reads.find(read => read.status === 'rejected');
        if (failure) setError(friendlyError(failure.reason, '记忆检索'));
        else {
          submittedQuery.current = value;
          setResults({ view, items: reads.flatMap(read => read.value) });
        }
      };
      const submitSearch = () => {
        setError('');
        setFocusKind('');
        void search(query.trim());
      };

      const selectMemory = async item => {
        detailSelection.current++;
        checkingDetail.current?.controller.abort();
        checkingDetail.current = null;
        setDetailCheck(null);
        setDetailLoading(!!item);
        if (!item) { replaceDetail(null); return; }
        // Search and graph payloads are previews, not verified edit baselines.
        requiredEventSeq.current++;
        replaceDetail({ ...item, content: undefined });
        await verifyLatestDetail.current();
      };

      const create = async () => {
        if (title.trim() === '' || text.trim() === '') return;
        setBusy(true);
        try {
          if (scope === 'global') {
            await requestMemory('marshal/memory/global', { title: title.trim(), text: text.trim(), kind: 'fact', importance: 0.6, tags: [], visibility: globalVisibility });
          }
          else if (scope === 'workspace') {
            if (!workspaceId) throw new Error('请先选择一个项目工作区');
            await requestMemory('marshal/memory/remember', { workspaceId, scope: 'workspace', title: title.trim(), text: text.trim(), ...(cue.trim() ? { cue: cue.trim() } : {}), kind: 'fact', importance: 0.6, tags: [] });
          }
          else {
            if (!agentId) throw new Error('请先选择一个智能体');
            await requestMemory('marshal/memory/remember', {
              agentId, ...(workspaceId ? { workspaceId } : {}), scope: 'agent',
              title: title.trim(), text: text.trim(), ...(cue.trim() ? { cue: cue.trim() } : {}), kind: 'fact', importance: 0.6, tags: [],
              ...(privateBackend === 'mnemon' && workspaceId && allowTaskRecall ? { visibility: 'group-safe' } : {}),
            });
          }
          setTitle(''); setText(''); setCue(''); setAllowTaskRecall(false); setFormOpen(false); await refresh();
        }
        catch (e) { if (lifetime.current) setError(friendlyError(e, '写入记忆')); }
        finally { if (lifetime.current) setBusy(false); }
      };

      const forget = async item => {
        if (!item || !window.confirm('删除这条记忆？')) return;
        const selection = detailSelection.current;
        try {
          if (item.scope === 'global') await requestMemory('marshal/memory/global/forget', { id: item.id });
          else await requestMemory('marshal/memory/forget', {
            ...(item.scope === 'agent' ? { agentId } : {}),
            ...(item.scope === 'workspace' ? { workspaceId } : {}),
            id: item.id,
          });
          if (detailSelection.current === selection && selectedRef.current?.id === item.id && selectedRef.current.scope === item.scope) {
            void selectMemory(null);
          }
          await refresh();
        }
        catch (e) { if (lifetime.current) setError(friendlyError(e, '删除记忆')); }
      };

      const decideProposal = async (item, action) => {
        const draft = drafts[item.id] || { title: item.title, text: item.content, visibility: item.visibility === 'all' ? 'all' : 'no-group' };
        try {
          if (action === 'reject') await requestMemory('marshal/memory/proposals/reject', { id: item.id });
          else await requestMemory('marshal/memory/proposals/approve', { id: item.id, title: draft.title, text: draft.text, visibility: draft.visibility });
          await refresh();
        }
        catch (e) {
          if (!lifetime.current) return;
          if (e && (e.code === 'sign-in-to-approve' || String(e.message || '').includes('sign-in-to-approve')))
            setApprovalNotice('请先登录机主账号后再审批全局记忆');
          else setError(friendlyError(e, '全局记忆审批'));
        }
      };

      const loadLatestConflict = () => {
        const conflict = conflictRef.current;
        if (!conflict) return;
        if (savingDetail.current || !detailVerified() || conflict.verifiedSeq < requiredEventSeq.current) {
          void verifyLatestDetail.current();
          return;
        }
        replaceDetail(conflict.remoteItem);
      };

      const saveGlobal = async (overwrite = false) => {
        const selection = detailSelection.current;
        if (savingDetail.current || !detailVerified()) return;
        const conflict = conflictRef.current;
        if (overwrite ? !conflict || conflict.deleted || conflict.verifiedSeq < requiredEventSeq.current : !!conflict) return;
        const current = selectedRef.current;
        if (!current || current.scope !== 'global' || typeof current.content !== 'string') return;
        const seq = requiredEventSeq.current;
        const canSend = () => detailVerified() && requiredEventSeq.current === seq
          && detailSelection.current === selection && currentView.current === view && selectedRef.current === current;
        const staleWrite = new DOMException('Memory edit baseline changed', 'AbortError');
        const text = editTextRef.current, visibility = editVisibilityRef.current;
        savingDetail.current = true;
        setSaving(true);
        let writeCompleted = false;
        try {
          if (!canSend()) return;
          const saved = await requestMemory('marshal/memory/global/update', { id: current.id, title: conflict?.remoteItem?.title ?? current.title, text, visibility }, lifetime.current?.signal, () => {
            if (!canSend()) throw staleWrite;
          });
          writeCompleted = true;
          if (detailSelection.current === selection && selectedRef.current === current && currentView.current === view && requiredEventSeq.current === seq) {
            selectedRef.current = saved.item;
            setSelected(saved.item);
            if (editTextRef.current === text) setEditText(editTextRef.current = saved.item.content || '');
            if (editVisibilityRef.current === visibility) setEditVisibility(editVisibilityRef.current = saved.item.visibility === 'all' ? 'all' : 'no-group');
            updateConflict(null);
          }
        }
        catch (e) { if (lifetime.current && e !== staleWrite) setError(friendlyError(e, '编辑全局记忆')); return; }
        finally {
          savingDetail.current = false;
          if (lifetime.current) {
            setSaving(false);
            if (verifiedEventSeq.current < requiredEventSeq.current) void verifyLatestDetail.current();
          }
        }
        if (requiredEventSeq.current === seq) await refresh();
        else await refreshRef.current?.request();
      };
      const saveBlocked = saving || !!detailCheck || !detailVerified();

      const layerTabs = [
        ['global', '全局记忆与审批' + (proposals.length > 0 ? ' (' + proposals.length + ')' : '')],
        ['agent', '智能体私有记忆'],
        ['workspace', '工作区共享记忆'],
      ];

      return h('div', { className: 'mv-memory-page' },
        h('header', { className: 'mv-memory-tools' },
          h('div', { role: 'tablist', className: 'mv-segment', 'aria-label': '三层记忆视图' },
            layerTabs.map(([key, label]) => h('button', {
              key, type: 'button', role: 'tab', 'aria-selected': layer === key,
              onClick: () => setLayer(key),
            }, label))),
          (fullCanvas || layer === 'agent') && h('select', { 'aria-label': '智能体', value: agentId, disabled: busy, onChange: event => {
            setAgentId(event.target.value); void selectMemory(null); setResults(null);
            setPrivateBackend(''); setHealth(null); setAllowTaskRecall(false); setError('');
          }, className: 'mv-scope-pick' },
            agents.length === 0 ? h('option', { value: '' }, '暂无智能体') : agents.map(item => h('option', { key: item.id, value: item.id }, item.name))),
          (fullCanvas || layer === 'workspace') && h('select', { 'aria-label': '项目工作区', value: workspaceId, disabled: busy, onChange: event => {
            setWorkspaceId(event.target.value); void selectMemory(null); setResults(null);
            setHealth(null); setError('');
          }, className: 'mv-scope-pick' },
            realWorkspaces.length === 0 ? h('option', { value: '' }, '暂无项目工作区') : realWorkspaces.map(ws => h('option', { key: ws.id, value: ws.id }, ws.label))),
          layer !== 'global' && privateBackend === 'mnemon' && h('span', { className: 'mv-memory-engine', title: '意图图谱与推索引引擎' }, 'Mnemon'),
          h('div', { className: 'mv-memory-search', role: 'search' },
            h(MvIcon, { name: 'search' }),
            h('input', { value: query, 'aria-label': '搜索记忆', onChange: event => setQuery(event.target.value),
              onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) submitSearch(); },
              placeholder: fullCanvas ? '搜索全域记忆…' : '搜索当前层级记忆…' }),
            h('button', { type: 'button', onClick: submitSearch }, '搜索')),
          h('div', { className: 'mv-memory-actions' },
            mvOpenDirect && mvDirectAgent && h(mvDirectLink, { key: activeAgentId, agent: mvDirectAgent, open: mvOpenDirect }),
            !fullCanvas && h('button', { type: 'button', className: 'mv-memory-new', 'aria-expanded': formOpen, onClick: () => { setScope(layer); setFormOpen(value => !value); } }, '＋ 记忆'),
            !fullCanvas && h('button', { type: 'button', 'aria-expanded': settingsOpen, onClick: () => setSettingsOpen(value => !value) }, '设置'))),
        h('div', { className: 'mv-memory-tools mv-memory-views' },
          h('div', { className: 'mv-segment', role: 'group', 'aria-label': '视图维度' },
            h('button', { type: 'button', 'aria-pressed': viewMode === '2d', onClick: () => { setViewMode('2d'); galaxyCtrlRef.current?.reset(); } }, '2D 平面'),
            h('button', { type: 'button', 'aria-pressed': viewMode === '3d', onClick: () => { setViewMode('3d'); galaxyCtrlRef.current?.reset(); } }, '3D 星系')),
          h('div', { className: 'mv-memory-actions' },
            !fullCanvas && h('button', { type: 'button', 'aria-pressed': listOpen, onClick: () => setListOpen(v => !v) }, listOpen ? '收起列表' : '记忆列表'),
            h('button', { type: 'button', 'aria-pressed': paused, onClick: () => setPaused(value => !value) }, paused ? '恢复漂移' : '暂停漂移'),
            h('button', { type: 'button', 'aria-pressed': fullCanvas, onClick: () => {
              if (!fullCanvas) { closeSidebar(); setFormOpen(false); setSettingsOpen(false); }
              setFullCanvas(!fullCanvas);
            } }, fullCanvas ? '退出全画布' : '全画布')),
          h('span', { className: 'mv-memory-meta', 'aria-label': '星系统计' },
            visibleGraph.nodes.length + ' 节点 · ' + visibleGraph.edges.length + ' 关联' +
            (health?.health?.length ? ' · 模糊 ' + health.health.reduce((sum, item) => sum + (item.fuzzy || 0), 0) + ' · 档案 ' + health.health.reduce((sum, item) => sum + (item.archived || 0), 0) : '')),
          h('div', { className: 'mv-memory-actions mv-memory-sync' },
            h('button', { type: 'button', onClick: async () => { setSyncNotice('同步中…'); try { const result = await requestMemory('marshal/memory/sync', { ...(activeAgentId ? { agentId: activeAgentId } : {}), ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}) }); setSyncNotice('推送 ' + (result.pushed ?? 0) + ' · 拉取 ' + (result.pulled ?? 0)); await refresh(); } catch (e) { if (lifetime.current) setSyncNotice(String(e.message || e)); } } }, '同步'),
            layer === 'global' && h('button', { type: 'button', onClick: async () => { setSyncNotice('迁移旧同步…'); try { const result = await requestMemory('marshal/memory/migrate-legacy', {}); setSyncNotice(result.migrated ? '已绑定 ' + result.migrated + ' 条旧记录' : '没有待迁移的旧记录'); } catch (e) { if (!lifetime.current) return; if (e && (e.code === 'sign-in-to-approve' || String(e.message || '').includes('sign-in-to-approve'))) setApprovalNotice('请先登录机主账号后再审批全局记忆'); setSyncNotice(String(e.message || e)); } } }, '迁移旧同步'),
            h('button', { type: 'button', onClick: () => { void refresh(); } }, '刷新'))),
        syncNotice !== '' && h('div', { style: { padding: '6px 18px', fontSize: 11, color: dswTheme.dim } }, syncNotice),
        !fullCanvas && settingsOpen && settings && h('div', { style: { padding: '10px 18px', display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, borderBottom: '1px solid #8883' } },
          [['autoSummary', '会话结束自动摘要'], ['autoRecall', '每轮自动召回'], ['allowGroupQuote', '群聊允许引用私有记忆']].map(([key, label]) => h('label', { key, style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: settings[key] !== false, onChange: async event => { const next = { ...settings, [key]: event.target.checked }; setSettings(next); try { const saved = await requestMemory('marshal/memory/settings', { [key]: event.target.checked }); setSettings(saved.settings); } catch { /* keep local */ } } }), label)),
          h('span', { style: { color: dswTheme.dim, marginLeft: 'auto' } }, '摘要模型：空 = 本地启发式')),
        !fullCanvas && settingsOpen && settings && h('div', { style: { padding: '0 18px 10px', display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, borderBottom: '1px solid #8883' } },
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 6 } }, '摘要 provider', h('input', { defaultValue: settings.summaryProvider ?? '', placeholder: 'empty = 本地', onBlur: async event => { const value = event.target.value.trim(); try { const saved = await requestMemory('marshal/memory/settings', { summaryProvider: value }); setSettings(saved.settings); } catch { /* keep local */ } }, style: { ...uiInput, width: 150 } })),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 6 } }, '摘要模型', h('input', { defaultValue: settings.summaryModel ?? '', placeholder: 'empty = 本地', onBlur: async event => { const value = event.target.value.trim(); try { const saved = await requestMemory('marshal/memory/settings', { summaryModel: value }); setSettings(saved.settings); } catch { /* keep local */ } }, style: { ...uiInput, width: 180 } }))),
        error !== '' && h('div', { style: { padding: '8px 18px', color: dswTheme.danger, fontSize: 12 } }, error),
        !fullCanvas && layer === 'global' && (proposals.length > 0 || approvalNotice !== '') && h('section', { style: { maxHeight: '30%', overflow: 'auto', padding: '10px 18px', borderBottom: '1px solid #8883', display: 'grid', gap: 8 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, '全局记忆审批' + (proposals.length > 0 ? ' · ' + proposals.length + ' 条待处理' : '')),
          approvalNotice !== '' && h('div', { style: { fontSize: 12, color: dswTheme.danger } }, approvalNotice),
          proposals.length === 0
            ? h('div', { style: { fontSize: 12, color: dswTheme.dim } }, '没有待审批的全局记忆。智能体提交的全局偏好会停在这里，同意后才会生效。')
            : proposals.map(item => {
              const draft = drafts[item.id] || { title: item.title, text: item.content, visibility: item.visibility === 'all' ? 'all' : 'no-group' };
              const patch = next => setDrafts(current => ({ ...current, [item.id]: { ...draft, ...next } }));
              return h('div', { key: item.id, style: { display: 'grid', gap: 6, padding: 8, border: '1px solid #8883', borderRadius: 10 } },
                h('div', { style: { fontSize: 11, color: dswTheme.dim } }, (item.agentId || '未知智能体') + ' · ' + new Date(item.createdAt || Date.now()).toLocaleString()),
                h('input', { value: draft.title, onChange: event => patch({ title: event.target.value }), style: uiInput }),
                h('textarea', { value: draft.text, rows: 3, onChange: event => patch({ text: event.target.value }), style: { ...uiInput, resize: 'vertical' } }),
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  h('select', { value: draft.visibility, onChange: event => patch({ visibility: event.target.value }), style: { ...uiInput, width: 140 } }, h('option', { value: 'all' }, '所有会话'), h('option', { value: 'no-group' }, '仅单聊')),
                  h('button', { type: 'button', style: uiButton(true), onClick: () => { void decideProposal(item, 'approve'); } }, '同意'),
                  h('button', { type: 'button', style: uiButton(false), onClick: () => { void decideProposal(item, 'reject'); } }, '拒绝')));
            })),
        !fullCanvas && formOpen && h('div', { style: { padding: '12px 18px', display: 'grid', gap: 8, borderBottom: '1px solid #8883' } },
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', { value: title, onChange: event => setTitle(event.target.value), placeholder: '标题', style: { ...uiInput, flex: 1, minWidth: 180 } }),
            h('select', { value: scope, onChange: event => setScope(event.target.value), style: { ...uiInput, width: 140 } },
              h('option', { value: 'global' }, '全局记忆'),
              h('option', { value: 'agent' }, '智能体私有'),
              h('option', { value: 'workspace' }, '工作区共享')),
            scope === 'global' && h('select', { value: globalVisibility, onChange: event => setGlobalVisibility(event.target.value), style: { ...uiInput, width: 130 } }, h('option', { value: 'all' }, '所有会话'), h('option', { value: 'no-group' }, '仅单聊'))),
          scope !== 'global' && h('input', { value: cue, onChange: event => setCue(event.target.value), placeholder: '触发场景 Cue（可选，例如：改看板状态机或发版前）', style: uiInput }),
          h('textarea', { value: text, onChange: event => setText(event.target.value), rows: 3, placeholder: '记忆内容…', style: { ...uiInput, resize: 'vertical' } }),
          scope === 'agent' && privateBackend === 'mnemon' && workspaceId && h('label', { style: { fontSize: 12 } },
            h('input', { type: 'checkbox', checked: allowTaskRecall, onChange: event => setAllowTaskRecall(event.target.checked) }),
            ' 允许本智能体在所选项目工作区的工单中使用这条记忆'),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } }, h('button', { type: 'button', style: uiButton(false), onClick: () => setFormOpen(false) }, '取消'), h('button', { type: 'button', disabled: busy, style: uiButton(true), onClick: () => { void create(); } }, busy ? '保存中…' : '保存'))),
        visibleResults !== null && (!visibleResults.length || !listOpen || fullCanvas) && h('div', { style: { maxHeight: 180, overflow: 'auto', borderBottom: '1px solid #8883', padding: '8px 18px', display: 'grid', gap: 4 } },
          visibleResults.length === 0 ? h('div', { style: { fontSize: 12, color: dswTheme.dim } }, '没有匹配的记忆') : visibleResults.map(item => h('button', { key: item.id, type: 'button', onClick: () => { void selectMemory(item); }, style: { textAlign: 'left', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '5px 0' } }, '[' + item.scope + '] ' + item.title))),
        h('div', { className: 'mv-memory-workbench' },
          !fullCanvas && listOpen && visibleGraph.nodes.length > 0 && h('div', { className: 'mv-memory-list', 'aria-label': '记忆目录' },
            h('div', { className: 'mv-memory-list-head' },
              h('span', { style: { fontWeight: 600, color: dswTheme.text } }, searchActive ? '搜索结果' : '记忆目录'),
              h('span', null, directoryNodes.length + (focusKind ? ' / ' + visibleGraph.nodes.length : '') + ' 条')),
            h('div', { className: 'mv-memory-list-body' },
              directoryNodes.map(item => {
                const [kindText, kindColor] = mvMemoryKindLabel(item.kind);
                const isSel = selected?.id === item.id && selected?.scope === item.scope;
                return h('button', {
                  key: (item.scope || '') + ':' + item.id,
                  type: 'button',
                  className: 'mv-memory-row',
                  'data-active': isSel ? 'true' : undefined, 'aria-pressed': isSel,
                  onClick: () => { void selectMemory(item); galaxyCtrlRef.current?.centerOn(item.id); },
                },
                  h('div', { className: 'mv-memory-row-title' }, item.title || '未命名记忆'),
                  h('div', { className: 'mv-memory-row-meta' },
                    h('span', { style: { width: 7, height: 7, borderRadius: 99, background: kindColor, flex: 'none' } }),
                    h('span', null, kindText),
                    domains.length > 1 && h('span', null, '· ' + mvMemoryScopeLabel(item.scope)[0]),
                    Number.isFinite(Number(item.importance)) && Number(item.importance) > 0 && h('span', { style: { marginLeft: 'auto' } }, Math.round(Number(item.importance) * 100) + '%')));
              }))),
          h('div', { className: 'mv-memory-canvas-shell', 'data-mode': viewMode },
            visibleGraph.nodes.length > 0 && h('div', { className: 'mv-memory-hud' },
              h('select', { className: 'mv-kind-picker', 'aria-label': '记忆类别', value: focusKind,
                onChange: event => setFocusKind(event.target.value) },
                h('option', { value: '' }, '全部 ' + visibleGraph.nodes.length),
                kindSummary.map(entry => h('option', { key: entry.kind, value: entry.kind }, entry.label + ' ' + entry.count))),
              h('div', { className: 'mv-memory-hud-bar mv-kind-legend', role: 'group', 'aria-label': '记忆类别' },
                kindSummary.length > 1 && h('button', {
                  type: 'button',
                  'aria-pressed': focusKind === '',
                  onClick: () => setFocusKind(''),
                }, '全部 ' + visibleGraph.nodes.length),
                kindSummary.map(entry => h('button', {
                  key: entry.kind,
                  type: 'button',
                  'aria-pressed': focusKind === entry.kind,
                  onClick: () => setFocusKind(cur => cur === entry.kind ? '' : entry.kind),
                },
                  h('span', { style: { width: 7, height: 7, borderRadius: 99, background: entry.color, flex: 'none' } }),
                  entry.label + ' ' + entry.count))),
              h('div', { className: 'mv-memory-hud-bar' },
                h('button', { type: 'button', 'aria-label': '缩小视图', onClick: () => galaxyCtrlRef.current?.zoomBy(1 / 1.25) }, '−'),
                h('span', { className: 'mv-zoom' }, zoomPct + '%'),
                h('button', { type: 'button', 'aria-label': '放大视图', onClick: () => galaxyCtrlRef.current?.zoomBy(1.25) }, '+'),
                h('button', { type: 'button', onClick: () => galaxyCtrlRef.current?.reset() }, '居中'))),
            h(MemoryGalaxy, { graph: visibleGraph, paused, viewMode, focusKind, controlRef: galaxyCtrlRef, onZoomChange: setZoomPct, selectedId: selected?.id, onSelect: selectMemory })),
          selected && h('aside', { className: 'mv-memory-detail', 'aria-label': '记忆详情' },
            h('div', { className: 'mv-memory-head' },
              h('div', { className: 'mv-tag-row' },
                mvMemoryChip(mvMemoryScopeLabel(selected.scope)[0], mvMemoryScopeLabel(selected.scope)[1], 'scope', true),
                mvMemoryChip(mvMemoryKindLabel(selected.kind)[0], mvMemoryKindLabel(selected.kind)[1], 'kind'),
                selected.scope === 'global' && mvMemoryChip(selected.visibility === 'all' ? '所有会话' : '仅单聊',
                  selected.visibility === 'all' ? '#2ea36a' : '#8b93a1', 'visibility'),
                selected.pinned && mvMemoryChip('已固定', '#d08a2a', 'pinned')),
              h('h3', { className: 'mv-memory-title' }, selected.title),
              h('div', { className: 'mv-memory-meta' },
                '清晰度 ' + mvMemoryClarity(selected.clarity),
                ' · 重要性 ' + Math.round((selected.importance || 0) * 100) + '%',
                ' · 访问 ' + (selected.accessCount || 0) + ' 次')),
            selected.cue && h('div', { className: 'mv-memory-cue' }, '触发场景 · ' + selected.cue),
            detailLoading ? h('p', { role: 'status', className: 'mv-muted' }, '正在读取记忆…') : selected.scope === 'global'
              ? h('div', { style: { display: 'grid', gap: 8 } },
                h('textarea', { value: editText, 'aria-label': '记忆正文', onChange: event => setEditText(editTextRef.current = event.target.value), rows: 6, style: { ...uiInput, resize: 'vertical' } }),
                h('select', { value: editVisibility, 'aria-label': '记忆可见性', onChange: event => setEditVisibility(editVisibilityRef.current = event.target.value), style: uiInput }, h('option', { value: 'all' }, '所有会话'), h('option', { value: 'no-group' }, '仅单聊')),
                detailConflict && h('div', { role: 'alert', className: 'mv-memory-conflict' },
                  h('p', null, detailConflict.deleted ? '远端记忆已被删除，本地草稿仍保留。' : '远端记忆已更新，本地草稿仍保留。'),
                  h('div', { className: 'mv-actions' },
                    h('button', { type: 'button', style: uiButton(false), disabled: saveBlocked, onClick: loadLatestConflict }, '载入最新版本'),
                    !detailConflict.deleted && h('button', { type: 'button', style: uiButton(false), disabled: saveBlocked, onClick: () => { void saveGlobal(true); } }, '覆盖保存'))),
                h('button', { type: 'button', style: uiButton(true), disabled: saveBlocked || !!detailConflict || typeof selected.content !== 'string', onClick: () => { void saveGlobal(); } }, '保存全局记忆'))
              : h('p', { className: 'mv-memory-body' }, selected.content),
            h('div', { className: 'mv-tag-row', style: { marginTop: 12 } }, (selected.tags || []).map(tag =>
              mvMemoryChip(tag, '#8b93a1', 'tag-' + tag))),
            h('div', { className: 'mv-actions', style: { marginTop: 16 } },
              h('button', { type: 'button', style: uiButton(false), onClick: () => { void forget(selected); } }, '删除'),
              h('button', { type: 'button', style: uiButton(false), onClick: () => { void selectMemory(null); } }, '关闭')))),
        graph.nodes.length === 0 && !searchActive && h('div', { style: { padding: '0 18px 18px', fontSize: 12, color: dswTheme.dim } },
          fullCanvas ? '当前没有可显示的记忆。' : layer === 'global' ? '还没有全局记忆。可点“＋ 记忆”写入，或审批智能体提交的偏好。'
            : layer === 'workspace' ? '所选项目工作区还没有共享记忆。工单总结会自动沉淀到这里，也可手动写入。'
              : '该智能体还没有私有记忆。会话结束后会自动生成摘要，也可点“＋ 记忆”手动写入。'));
    }

