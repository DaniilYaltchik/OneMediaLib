import { requestUrl } from 'obsidian';
import { ShikiItem, ShikimoriKind } from './types';

const BASE = 'https://shikimori.one/api';
const SITE = 'https://shikimori.one';
function roleNames(value: any): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return values.map((role: any) => String(typeof role === 'string' ? role : role?.name ?? '').trim()).filter(Boolean);
}
export function isMainShikimoriCharacter(character: any): boolean {
  return roleNames(character?.roles).some(role => ['main', 'главный', 'главная роль'].includes(role.toLocaleLowerCase()));
}
export function normalizeShikimoriImageUrl(value?: string): string | undefined {
  if (!value) return undefined;
  const source = String(value).trim();
  if (!source) return undefined;
  if (source.startsWith('//')) return `https:${source}`;
  if (/^https?:\/\//i.test(source)) return source;
  if (source.startsWith('/')) return `${SITE}${source}`;
  return source;
}
function resource(kind: ShikimoriKind): 'animes' | 'mangas' { return kind === 'anime' ? 'animes' : 'mangas'; }
function media(raw: any, kind: ShikimoriKind): ShikiItem {
  const studios = Array.isArray(raw.studios) ? raw.studios.map((studio: any) => typeof studio === 'string' ? { name: studio } : studio).filter((studio: any) => studio?.name) : [];
  const categoryRecords=Array.isArray(raw.genres)?raw.genres.map((g:any)=>({id:g.id,mal_id:g.mal_id,name:g.name,russian:g.russian,kind:g.kind,type:g.type})):[];
  return { ...raw, id: Number(raw.id), kind, categoryRecords, genres: categoryRecords.map(g=>({name:g.russian||g.name||''})).filter(g=>g.name), studios, publishers: raw.publishers ?? [], image: raw.image ? { original: normalizeShikimoriImageUrl(raw.image.original), preview: normalizeShikimoriImageUrl(raw.image.preview), x96: normalizeShikimoriImageUrl(raw.image.x96) } : undefined };
}
export class ShikimoriService {
  private lastRequestAt = 0;
  private cache = new Map<string,{expires:number;value:unknown}>();
  constructor(private userAgent: () => string) {}
  private async waitForRequestSlot() {
    // Keep the same low request rate for both REST and GraphQL requests.
    const wait = Math.max(0, 700 - (Date.now() - this.lastRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    this.lastRequestAt = Date.now();
  }
  private async get<T>(path: string): Promise<T> {
    const cached=this.cache.get(path);if(cached&&cached.expires>Date.now())return cached.value as T;
    await this.waitForRequestSlot();
    const response = await requestUrl({ url: `${BASE}${path}`, headers: { 'User-Agent': this.userAgent(), Accept: 'application/json' }, throw: false });
    if (response.status === 429) throw new Error('Shikimori ограничил частоту запросов. Подождите минуту и повторите.');
    if (response.status < 200 || response.status >= 300) {
      const detail = this.errorText(response.text);
      throw new Error(`Shikimori ответил с кодом ${response.status}${detail ? `: ${detail}` : '.'}`);
    }
    try { const value=response.json as T;if(this.cache.size>=100)this.cache.delete(this.cache.keys().next().value!);this.cache.set(path,{expires:Date.now()+5*60_000,value});return value; }
    catch { throw new Error('Shikimori вернул ответ в неожиданном формате.'); }
  }
  private errorText(body: string): string {
    if (!body) return '';
    try {
      const parsed = JSON.parse(body);
      const errors = parsed.errors;
      if (Array.isArray(errors)) return errors.map(x => typeof x === 'string' ? x : x?.message ?? JSON.stringify(x)).join('; ').slice(0, 500);
      if (typeof errors === 'string') return errors.slice(0, 500);
      return String(parsed.error_description ?? parsed.error ?? parsed.message ?? body).slice(0, 500);
    } catch { return body.replace(/\s+/g, ' ').slice(0, 500); }
  }
  async search(kind: ShikimoriKind, query: string): Promise<ShikiItem[]> {
    if (!query.trim()) return [];
    const rows = await this.get<any[]>(`/${resource(kind)}?search=${encodeURIComponent(query)}&limit=20&order=popularity`);
    return rows.map(x => media(x, kind));
  }
  async details(kind: ShikimoriKind, id: number): Promise<ShikiItem> {
    const rawDetail = await this.get<any>(`/${resource(kind)}/${id}`);
    const item=media(rawDetail, kind);
    const inlinePersonRoles = rawDetail?.personRoles ?? rawDetail?.person_roles;
    if (Array.isArray(inlinePersonRoles)) item.authors = this.originalAuthors(inlinePersonRoles);
    else {
      try { item.authors = this.originalAuthors(await this.fetchPersonRoles(kind, id)); }
      catch { /* Keep known author metadata on refresh; never guess from another staff role. */ }
    }
    try { item.characters = await this.mainCharacters(kind, id); }
    catch { /* Keep title metadata if the optional character endpoint is unavailable. */ }
    item.shikimoriDetailsVersion = item.authors !== undefined && item.characters !== undefined ? 1 : 0;
    return item;
  }
  async mainCharacters(kind: ShikimoriKind, id: number): Promise<NonNullable<ShikiItem['characters']>> {
    const cacheKey = `main-characters:${kind}:${id}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.value as NonNullable<ShikiItem['characters']>;
    const roles: any[] = [];
    const seenPages = new Set<string>();
    const pageSize = 50;
    for (let page = 1; ; page++) {
      const batch = await this.get<any>(`/${resource(kind)}/${id}/roles?page=${page}&limit=${pageSize}`);
      if (!Array.isArray(batch) || !batch.length) break;
      // The REST API currently sends roles as a string, while older responses used arrays.
      const signature = batch.map((role: any) => `${role?.character?.id ?? ''}:${role?.person?.id ?? ''}:${roleNames(role?.roles).join(',')}`).join('|');
      if (seenPages.has(signature)) break;
      seenPages.add(signature);
      roles.push(...batch);
      if (batch.length < pageSize) break;
    }
    const characters = new Map<number, NonNullable<ShikiItem['characters']>[number]>();
    for (const row of roles) {
      const names = roleNames(row?.roles);
      if (!names.some(name => ['main', 'главный', 'главная роль'].includes(name.toLocaleLowerCase())) || row?.character?.id == null) continue;
      const raw = row.character, characterId = Number(raw.id);
      if (!Number.isFinite(characterId) || characterId <= 0) continue;
      const image = raw.image ? { original: normalizeShikimoriImageUrl(raw.image.original), preview: normalizeShikimoriImageUrl(raw.image.preview), x96: normalizeShikimoriImageUrl(raw.image.x96) } : undefined;
      const previous = characters.get(characterId);
      characters.set(characterId, { ...previous, id: characterId, name: raw.name ?? previous?.name ?? '', russian: raw.russian ?? previous?.russian, url: normalizeShikimoriImageUrl(raw.url), roles: Array.from(new Set([...(previous?.roles ?? []), ...names])), image: image ?? previous?.image });
    }
    const result = [...characters.values()].filter(character => character.name);
    if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(cacheKey, { expires: Date.now() + 5 * 60_000, value: result });
    return result;
  }
  private async fetchPersonRoles(kind: ShikimoriKind, id: number): Promise<any[]> {
    const cacheKey = `graphql:personRoles:${kind}:${id}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.value as any[];
    const collection = kind === 'anime' ? 'animes' : 'mangas';
    const query = `query($id: String!) { ${collection}(ids: $id, limit: 1, censored: false) { personRoles { id rolesRu rolesEn person { id name russian url } } } }`;
    await this.waitForRequestSlot();
    const response = await requestUrl({
      url: `${SITE}/api/graphql`, method: 'POST',
      headers: { 'User-Agent': this.userAgent(), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { id: String(id) } }), throw: false
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`Shikimori personRoles вернул код ${response.status}.`);
    const result = response.json as any;
    if (Array.isArray(result?.errors) && result.errors.length) throw new Error('Shikimori не вернул personRoles.');
    const entry = result?.data?.[collection]?.[0];
    if (!entry || !Array.isArray(entry.personRoles)) throw new Error('В ответе Shikimori отсутствует personRoles.');
    if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(cacheKey, { expires: Date.now() + 5 * 60_000, value: entry.personRoles });
    return entry.personRoles;
  }
  private originalAuthors(rows: any[]): NonNullable<ShikiItem['authors']> {
    const authors = new Map<string, NonNullable<ShikiItem['authors']>[number]>();
    for (const role of rows) {
      const roleNames = Array.isArray(role?.rolesEn) ? role.rolesEn.map((value: unknown) => String(value).trim()) : [];
      // Shikimori's personRoles uses the canonical English role name "Original Creator".
      // Directors, writers, assistants, and other production roles are deliberately excluded.
      if (!roleNames.some(name => name.toLocaleLowerCase() === 'original creator')) continue;
      const person = role?.person;
      if (person?.id == null || !person.name) continue;
      const key = String(person.id);
      authors.set(key, { id: Number(person.id), name: person.name, russian: person.russian || undefined, url: normalizeShikimoriImageUrl(person.url), roles: roleNames });
    }
    return [...authors.values()];
  }
  async profile(username: string): Promise<any> { return this.get(`/users/${encodeURIComponent(username)}`); }
  async userList(kind: ShikimoriKind, userId: number | string): Promise<any[]> {
    const all: any[] = [];
    const pageSize = 5000;
    for (let page = 1; page <= 100; page++) {
      // The REST API accepts one status per request; omitting status returns every status.
      const rows = await this.get<any>(`/users/${encodeURIComponent(String(userId))}/${kind}_rates?limit=${pageSize}&page=${page}`);
      if (!Array.isArray(rows)) throw new Error('Shikimori вернул список пользователя не в виде массива.');
      all.push(...rows);
      if (rows.length < pageSize) return all;
    }
    return all;
  }
}
