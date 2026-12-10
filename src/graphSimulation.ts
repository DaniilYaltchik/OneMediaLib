export interface Point { x: number; y: number }
export interface Camera extends Point { zoom: number }
export interface Body extends Point { key: string }
export interface Spring<T extends Body> { left: T; right: T; strength: number }
export const limit = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** Deterministic area-filling seed, with no viewport or circular boundary. */
export function seedPosition(index: number, count: number): Point {
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
  return { x: (index % columns - (columns - 1) / 2) * 110 + Math.sin(index * 17) * 24,
    y: (Math.floor(index / columns) - (Math.ceil(count / columns) - 1) / 2) * 110 + Math.cos(index * 23) * 24 };
}
export function screenToWorld(p: Point, camera: Camera, width: number, height: number): Point {
  return { x: camera.x + (p.x - width / 2) / camera.zoom, y: camera.y + (p.y - height / 2) / camera.zoom };
}
export function moveCamera(camera: Camera, from: Point, to: Point, ratio: number, width: number, height: number) {
  const anchor = screenToWorld(from, camera, width, height);
  camera.zoom = limit(camera.zoom * ratio, 0.015, 5);
  camera.x = anchor.x - (to.x - width / 2) / camera.zoom;
  camera.y = anchor.y - (to.y - height / 2) / camera.zoom;
}
export function fitCamera(nodes: Point[], width: number, height: number): Camera {
  if (!nodes.length) return { x: 0, y: 0, zoom: 1 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y); }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2,
    zoom: limit(Math.min(width / (maxX - minX + 160), height / (maxY - minY + 160)), 0.015, 1.5) };
}

/** Fixed world-space timesteps; a spatial hash bounds short-range repulsion work. */
export class GraphSimulation<T extends Body> {
  readonly degree = new Map<string, number>();
  private velocity = new Map<T, Point>();
  private quiet = 0;
  private ticks = 0;
  active = true;
  pinned: T | null = null;
  constructor(readonly nodes: T[], readonly springs: Spring<T>[]) {
    for (const n of nodes) { this.degree.set(n.key, 0); this.velocity.set(n, { x: 0, y: 0 }); }
    for (const e of springs) for (const n of [e.left, e.right]) this.degree.set(n.key, this.degree.get(n.key)! + 1);
  }
  mass(n: T) { return 1 + Math.min(3, Math.log1p(this.degree.get(n.key) ?? 0) * 0.6); }
  radius(n: T) { return limit(7 + Math.sqrt(this.degree.get(n.key) ?? 0), 7, 17); }
  wake() { this.active = true; this.ticks = 0; this.quiet = 0; }
  step() {
    if (!this.active) return;
    this.ticks++;
    const cellSize = 240, cells = new Map<string, T[]>(), forces = new Map<T, Point>();
    let cx = 0, cy = 0;
    for (const n of this.nodes) {
      cx += n.x; cy += n.y; forces.set(n, { x: 0, y: 0 });
      const key = `${Math.floor(n.x / cellSize)},${Math.floor(n.y / cellSize)}`;
      const bucket = cells.get(key) ?? []; bucket.push(n); cells.set(key, bucket);
    }
    cx /= Math.max(1, this.nodes.length); cy /= Math.max(1, this.nodes.length);
    const applyPair = (a: T, b: T, force: number, dx: number, dy: number, distance: number) => {
      const fa = forces.get(a)!, fb = forces.get(b)!;
      fa.x += dx / distance * force; fa.y += dy / distance * force;
      fb.x -= dx / distance * force; fb.y -= dy / distance * force;
    };
    const indices = new Map(this.nodes.map((n, i) => [n, i]));
    for (const a of this.nodes) {
      const gx = Math.floor(a.x / cellSize), gy = Math.floor(a.y / cellSize);
      for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) {
        for (const b of cells.get(`${x},${y}`) ?? []) {
          if (indices.get(b)! <= indices.get(a)!) continue;
          let dx = a.x - b.x, dy = a.y - b.y, distance = Math.hypot(dx, dy);
          if (distance > cellSize) continue;
          if (distance < 0.01) { dx = Math.sin(indices.get(a)! * 7 + indices.get(b)! + 1); dy = Math.cos(indices.get(a)! * 7 + indices.get(b)! + 1); distance = 1; }
          const gap = this.radius(a) + this.radius(b) + 18;
          const force = 380 / Math.max(distance * distance, 36) * (1 - distance / cellSize) + Math.max(0, gap - distance) * 0.5;
          applyPair(a, b, force, dx, dy, distance);
        }
      }
    }
    for (const e of this.springs) {
      const dx = e.right.x - e.left.x, dy = e.right.y - e.left.y, distance = Math.max(0.01, Math.hypot(dx, dy));
      const strength = limit(e.strength, 0, 1);
      const degree = Math.max(this.degree.get(e.left.key)!, this.degree.get(e.right.key)!);
      const force = (distance - (180 - strength * 55)) * 0.025 * (0.25 + 0.75 * strength) / Math.sqrt(Math.max(1, degree));
      applyPair(e.left, e.right, force, dx, dy, distance);
    }
    let speed = 0;
    const boundary = Math.max(300, Math.sqrt(this.nodes.length) * 85);
    const cooling = Math.max(0.08, 1 - this.ticks / 1600);
    for (const n of this.nodes) {
      const v = this.velocity.get(n)!, f = forces.get(n)!;
      if (n === this.pinned) { v.x = 0; v.y = 0; continue; }
      const dx = cx - n.x, dy = cy - n.y, distance = Math.max(1, Math.hypot(dx, dy));
      // A soft outer envelope retains isolates without assigning them a target node.
      const retention = Math.max(0, distance - boundary) * 0.002;
      f.x += dx / distance * retention; f.y += dy / distance * retention;
      v.x = limit((v.x + f.x * cooling / this.mass(n)) * 0.72, -12, 12);
      v.y = limit((v.y + f.y * cooling / this.mass(n)) * 0.72, -12, 12);
      n.x += v.x; n.y += v.y; speed = Math.max(speed, Math.hypot(v.x, v.y));
    }
    this.quiet = speed < 0.045 ? this.quiet + 1 : 0;
    if (!this.pinned && (this.quiet > 35 || this.ticks >= 2000)) this.active = false;
  }
}
