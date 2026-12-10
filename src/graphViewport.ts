import { Body, Camera, GraphSimulation, Point, fitCamera, moveCamera, screenToWorld } from './graphSimulation';

const namespace = 'http://www.w3.org/2000/svg';
export interface VisualEdge<T extends Body> { key: string; left: T; right: T; manual: boolean; automatic: boolean; comparison: { score: number } | null }
interface Pointer extends Point { start: Point; node?: string; edge?: string; moved: boolean; time: number }

/** Owns animation, culling and input; never changes the graph's real edges. */
export class GraphViewport<T extends Body, E extends VisualEdge<T>> {
  private frame = 0;
  private previousTime = 0;
  private accumulator = 0;
  private width = 1;
  private height = 1;
  private pointers = new Map<number, Pointer>();
  private nodesByKey: Map<string, T>;
  private groups = new Map<string, SVGGElement>();
  private lines = new Map<string, SVGLineElement>();
  private paths = new Map<string, SVGPathElement>();
  private observer: ResizeObserver;
  private pinching = false;
  private selectedEdgeKey = '';
  private disposed = false;
  private initialized = false;
  readonly simulation: GraphSimulation<T>;
  constructor(private svg: SVGSVGElement, private viewport: SVGGElement, private nodeLayer: SVGGElement,
    private linkLayer: SVGGElement, private nodes: T[], private edges: E[], private camera: Camera,
    private selected: () => string, private title: (node: T) => string,
    private select: (node: T) => void, private edgeSelect: (edge: E) => void,
    private decorate: (node: T, group: SVGGElement) => void,
    private savePosition: (node: T) => void, active: boolean, private initialFit: boolean) {
    this.nodesByKey = new Map(nodes.map(n => [n.key, n]));
    this.simulation = new GraphSimulation(nodes, edges.map(e => ({ left: e.left, right: e.right, strength: e.comparison?.score ?? 1 })));
    this.simulation.active = active && nodes.length > 0;
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(svg);
    svg.addEventListener('pointerdown', this.down);
    svg.addEventListener('pointermove', this.move);
    svg.addEventListener('pointerup', this.up);
    svg.addEventListener('pointercancel', this.cancel);
    svg.addEventListener('lostpointercapture', this.cancel);
    svg.addEventListener('wheel', this.wheel, { passive: false });
    this.resize();
  }
  private resize() {
    const bounds = this.svg.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    this.width = bounds.width; this.height = bounds.height;
    this.svg.setAttribute('viewBox', `0 0 ${this.width} ${this.height}`);
    if (!this.initialized && this.initialFit) Object.assign(this.camera, fitCamera(this.nodes, this.width, this.height));
    this.initialized = true;
    this.requestRender();
  }
  fit() { Object.assign(this.camera, fitCamera(this.nodes, this.width, this.height)); this.requestRender(); }
  requestRender = () => { if (!this.disposed && !this.frame) this.frame = requestAnimationFrame(this.animate); };
  private animate = (time: number) => {
    this.frame = 0;
    const elapsed = this.previousTime ? Math.min(100, time - this.previousTime) : 1000 / 60;
    this.previousTime = time;
    if (this.simulation.active) {
      this.accumulator += elapsed;
      // Slow devices take fewer steps per second, with identical world-space forces.
      let steps = 0;
      const start = performance.now();
      while (this.accumulator >= 1000 / 60 && steps < 3) {
        this.simulation.step(); this.accumulator -= 1000 / 60; steps++;
        if (performance.now() - start > 9) break;
      }
      this.accumulator = Math.min(this.accumulator, 1000 / 30);
      for (const n of this.nodes) this.savePosition(n);
    }
    this.render();
    if (this.simulation.active) this.requestRender();
    else { this.previousTime = 0; this.accumulator = 0; }
  };
  private render() {
    const { x, y, zoom } = this.camera;
    this.viewport.setAttribute('transform', `translate(${this.width / 2 - x * zoom} ${this.height / 2 - y * zoom}) scale(${zoom})`);
    const pad = 80 / zoom, left = x - this.width / zoom / 2 - pad, right = x + this.width / zoom / 2 + pad;
    const top = y - this.height / zoom / 2 - pad, bottom = y + this.height / zoom / 2 + pad;
    const visibleNodes = new Set<string>(), visibleEdges = new Set<string>();
    for (const n of this.nodes) {
      const selected = this.selected() === n.key;
      if (!selected && (n.x < left || n.x > right || n.y < top || n.y > bottom)) continue;
      visibleNodes.add(n.key);
      let g = this.groups.get(n.key);
      if (!g) {
        g = document.createElementNS(namespace, 'g'); g.setAttribute('class', 'ss-graph-node'); g.dataset.key = n.key;
        g.setAttribute('role', 'button'); g.setAttribute('tabindex', '0'); g.setAttribute('aria-label', this.title(n));
        const circle = document.createElementNS(namespace, 'circle'); circle.setAttribute('r', String(this.simulation.radius(n))); g.appendChild(circle);
        const label = document.createElementNS(namespace, 'text'); label.setAttribute('x', String(this.simulation.radius(n) + 5)); label.setAttribute('y', '4'); label.textContent = this.title(n).slice(0, 34); g.appendChild(label);
        this.decorate(n, g); this.nodeLayer.appendChild(g); this.groups.set(n.key, g);
      }
      g.classList.toggle('is-selected', selected);
      g.setAttribute('transform', `translate(${n.x} ${n.y})`);
      const degree = this.simulation.degree.get(n.key) ?? 0;
      const showLabel = selected || zoom >= 0.9 || (zoom >= 0.5 && degree >= 3) || (zoom >= 0.25 && degree >= 12);
      g.querySelector('text')!.style.display = showLabel ? '' : 'none';
    }
    const batches = new Map<string, string[]>();
    for (const e of this.edges) {
      if (!segmentVisible(e.left, e.right, left, top, right, bottom)) continue;
      if (this.edges.length > 2500) {
        const style = `ss-graph-edge${e.manual ? ' is-manual' : ''}${e.automatic ? ' is-automatic' : ''}`;
        const batch = batches.get(style) ?? [];
        batch.push(`M${e.left.x.toFixed(1)},${e.left.y.toFixed(1)}L${e.right.x.toFixed(1)},${e.right.y.toFixed(1)}`);
        batches.set(style, batch); continue;
      }
      visibleEdges.add(e.key);
      let line = this.lines.get(e.key);
      if (!line) {
        line = document.createElementNS(namespace, 'line'); line.dataset.edge = e.key;
        line.setAttribute('class', `ss-graph-edge${e.manual ? ' is-manual' : ''}${e.automatic ? ' is-automatic' : ''}`);
        line.setAttribute('tabindex', '0'); line.setAttribute('aria-label', `${this.title(e.left)} — ${this.title(e.right)}`);
        line.onkeydown = event => { if (event.key === 'Enter') { this.selectedEdgeKey = e.key; this.edgeSelect(e); this.requestRender(); } };
        this.linkLayer.appendChild(line); this.lines.set(e.key, line);
      }
      line.setAttribute('x1', String(e.left.x)); line.setAttribute('y1', String(e.left.y)); line.setAttribute('x2', String(e.right.x)); line.setAttribute('y2', String(e.right.y));
      line.classList.toggle('is-selected', e.key === this.selectedEdgeKey);
    }
    const selectedEdge = this.edges.find(e => e.key === this.selectedEdgeKey);
    if (this.edges.length > 2500 && selectedEdge) batches.set('ss-graph-edge is-selected', [`M${selectedEdge.left.x},${selectedEdge.left.y}L${selectedEdge.right.x},${selectedEdge.right.y}`]);
    for (const [key, g] of this.groups) if (!visibleNodes.has(key)) { g.remove(); this.groups.delete(key); }
    for (const [key, line] of this.lines) if (!visibleEdges.has(key)) { line.remove(); this.lines.delete(key); }
    for (const [style, segments] of batches) {
      let path = this.paths.get(style);
      if (!path) { path = document.createElementNS(namespace, 'path'); path.setAttribute('class', style); path.setAttribute('fill', 'none'); this.linkLayer.appendChild(path); this.paths.set(style, path); }
      path.setAttribute('d', segments.join(''));
    }
    for (const [style, path] of this.paths) if (!batches.has(style)) { path.remove(); this.paths.delete(style); }
  }
  private point(event: PointerEvent | WheelEvent): Point { const r = this.svg.getBoundingClientRect(); return { x: event.clientX - r.left, y: event.clientY - r.top }; }
  private hit(p: Point, touch: boolean) {
    let best: T | undefined, distance = Infinity;
    const world = screenToWorld(p, this.camera, this.width, this.height);
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - world.x, n.y - world.y) * this.camera.zoom;
      if (d <= Math.max(touch ? 22 : 8, this.simulation.radius(n) * this.camera.zoom) && d < distance) { best = n; distance = d; }
    }
    return best;
  }
  private down = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const p = this.point(event), node = this.hit(p, event.pointerType !== 'mouse');
    const world = screenToWorld(p, this.camera, this.width, this.height);
    let edge: E | undefined, nearest = 7 / this.camera.zoom;
    if (!node) for (const candidate of this.edges) {
      const a = candidate.left, b = candidate.right, dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((world.x - a.x) * dx + (world.y - a.y) * dy) / Math.max(1, dx * dx + dy * dy)));
      const d = Math.hypot(world.x - a.x - t * dx, world.y - a.y - t * dy);
      if (d < nearest) { nearest = d; edge = candidate; }
    }
    this.pointers.set(event.pointerId, { ...p, start: p, node: node?.key, edge: edge?.key, moved: false, time: performance.now() });
    this.svg.setPointerCapture(event.pointerId);
    if (this.pointers.size > 1) {
      this.pinching = true; this.simulation.pinned = null;
      for (const pointer of this.pointers.values()) pointer.moved = true;
    }
  };
  private move = (event: PointerEvent) => {
    const pointer = this.pointers.get(event.pointerId); if (!pointer) return;
    event.preventDefault();
    const previous = [...this.pointers.values()].map(p => ({ x: p.x, y: p.y }));
    const old = { x: pointer.x, y: pointer.y }, p = this.point(event);
    if (!pointer.moved && Math.hypot(p.x - pointer.start.x, p.y - pointer.start.y) < 6) return;
    pointer.moved = true; pointer.x = p.x; pointer.y = p.y;
    if (this.pointers.size >= 2) {
      const current = [...this.pointers.values()];
      const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      const before = Math.hypot(previous[0].x - previous[1].x, previous[0].y - previous[1].y);
      const after = Math.hypot(current[0].x - current[1].x, current[0].y - current[1].y);
      moveCamera(this.camera, mid(previous[0], previous[1]), mid(current[0], current[1]), before > 1 ? after / before : 1, this.width, this.height);
    } else if (pointer.node && !this.pinching) {
      const node = this.nodesByKey.get(pointer.node)!;
      node.x += (p.x - old.x) / this.camera.zoom; node.y += (p.y - old.y) / this.camera.zoom;
      this.simulation.pinned = node; this.simulation.wake(); this.savePosition(node);
    } else moveCamera(this.camera, old, p, 1, this.width, this.height);
    this.requestRender();
  };
  private finish(event: PointerEvent, cancelled: boolean) {
    const pointer = this.pointers.get(event.pointerId); if (!pointer) return;
    this.pointers.delete(event.pointerId);
    if (!cancelled && !pointer.moved && !this.pinching && performance.now() - pointer.time < 500) {
      const node = pointer.node ? this.nodesByKey.get(pointer.node) : undefined;
      if (node) { this.selectedEdgeKey = ''; this.select(node); }
      else {
        const edge = this.edges.find(e => e.key === pointer.edge); if (edge) { this.selectedEdgeKey = edge.key; this.edgeSelect(edge); }
      }
    }
    if (this.simulation.pinned) { this.simulation.pinned = null; this.simulation.wake(); }
    if (!this.pointers.size) this.pinching = false;
    if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
    this.requestRender();
  }
  private up = (event: PointerEvent) => this.finish(event, false);
  private cancel = (event: PointerEvent) => this.finish(event, true);
  private wheel = (event: WheelEvent) => {
    event.preventDefault(); const p = this.point(event);
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1);
    moveCamera(this.camera, p, p, Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.002), this.width, this.height);
    this.requestRender();
  };
  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); this.observer.disconnect();
    this.svg.removeEventListener('pointerdown', this.down); this.svg.removeEventListener('pointermove', this.move);
    this.svg.removeEventListener('pointerup', this.up); this.svg.removeEventListener('pointercancel', this.cancel);
    this.svg.removeEventListener('lostpointercapture', this.cancel); this.svg.removeEventListener('wheel', this.wheel);
    for (const id of this.pointers.keys()) if (this.svg.hasPointerCapture(id)) this.svg.releasePointerCapture(id);
    this.pointers.clear(); for (const n of this.nodes) this.savePosition(n);
  }
}

/** Liang–Barsky clipping includes edges crossing the viewport with both ends outside. */
export function segmentVisible(a: Point, b: Point, left: number, top: number, right: number, bottom: number) {
  let low = 0, high = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const p = [-dx, dx, -dy, dy], q = [a.x - left, right - a.x, a.y - top, bottom - a.y];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; continue; }
    const t = q[i] / p[i]; if (p[i] < 0) low = Math.max(low, t); else high = Math.min(high, t);
    if (low > high) return false;
  }
  return true;
}
