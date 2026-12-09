import { ShelfSettings, ShelfTag } from './types';

/** Stable tag IDs are stored on title notes; names and colors live in plugin preferences. */
export class TagManager {
  constructor(private settings: () => ShelfSettings, private save: () => Promise<void>) {}
  all(): ShelfTag[] { return this.settings().tags ?? []; }
  get(id: string): ShelfTag | undefined { return this.all().find(tag => tag.id === id); }
  label(id: string): string { return this.get(id)?.name ?? id; }
  color(id: string): string { return this.get(id)?.color ?? 'var(--interactive-accent)'; }
  async ensure(name: string): Promise<ShelfTag | undefined> {
    const clean = name.trim();
    if (!clean) return undefined;
    const existing = this.all().find(tag => tag.name.toLocaleLowerCase() === clean.toLocaleLowerCase());
    if (existing) return existing;
    const created: ShelfTag = { id: crypto.randomUUID(), name: clean, color: '#8b7bea' };
    this.settings().tags = [...this.all(), created];
    await this.save();
    return created;
  }
  normalize(values: unknown): string[] { return Array.isArray(values) ? values.map(value => typeof value === 'string' ? value : String(value?.id ?? '')).filter(Boolean) : []; }
}
