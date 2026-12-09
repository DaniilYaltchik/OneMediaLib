import { requestUrl } from 'obsidian';
import { ShelfEntry } from './types';

const API = 'https://www.googleapis.com/books/v1/volumes';

export interface GoogleBookVolume {
  id: string;
  title: string;
  subtitle?: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  categories: string[];
  description?: string;
  cover?: string;
  pageCount?: number;
  language?: string;
  isbn10?: string;
  isbn13?: string;
  infoLink?: string;
}

function normalizeVolume(raw: any): GoogleBookVolume {
  const info = raw?.volumeInfo ?? {};
  const identifiers = Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : [];
  const imageLinks = info.imageLinks ?? {};
  const cover = imageLinks.extraLarge ?? imageLinks.large ?? imageLinks.medium ?? imageLinks.thumbnail ?? imageLinks.smallThumbnail;
  return {
    id: String(raw?.id ?? ''),
    title: String(info.title ?? '').trim(),
    subtitle: info.subtitle ? String(info.subtitle).trim() : undefined,
    authors: Array.isArray(info.authors) ? info.authors.map((value: unknown) => String(value).trim()).filter(Boolean) : [],
    publisher: info.publisher ? String(info.publisher).trim() : undefined,
    publishedDate: info.publishedDate ? String(info.publishedDate).trim() : undefined,
    categories: Array.isArray(info.categories) ? info.categories.map((value: unknown) => String(value).trim()).filter(Boolean) : [],
    description: info.description ? String(info.description) : undefined,
    cover: typeof cover === 'string' ? cover.replace(/^http:/i, 'https:').replace(/&edge=curl/gi, '') : undefined,
    pageCount: Number.isFinite(Number(info.pageCount)) && Number(info.pageCount) > 0 ? Number(info.pageCount) : undefined,
    language: info.language ? String(info.language) : undefined,
    isbn10: identifiers.find((value: any) => value?.type === 'ISBN_10')?.identifier,
    isbn13: identifiers.find((value: any) => value?.type === 'ISBN_13')?.identifier,
    infoLink: info.infoLink ?? info.canonicalVolumeLink,
  };
}

export class GoogleBooksService {
  private lastRequestAt=0;
  private requestQueue:Promise<void>=Promise.resolve();
  private cache=new Map<string,{expires:number;value:any}>();
  private inFlight=new Map<string,Promise<any>>();
  constructor(private apiKey:()=>string=()=> ''){}

  async search(query: string): Promise<GoogleBookVolume[]> {
    const term = query.trim();
    if (!term) return [];
    const payload = await this.get(`?q=${encodeURIComponent(term)}&maxResults=20&printType=books&orderBy=relevance`);
    if (!payload || !Array.isArray(payload.items)) return [];
    return payload.items.map(normalizeVolume).filter((volume: GoogleBookVolume) => volume.id && volume.title);
  }

  async details(volumeId: string): Promise<GoogleBookVolume> {
    const id = volumeId.trim();
    if (!id) throw new Error('У записи Google Books отсутствует Volume ID.');
    const raw = await this.get(`/${encodeURIComponent(id)}`);
    const volume = normalizeVolume(raw);
    if (!volume.id || !volume.title) throw new Error('Google Books вернул неполные сведения о книге.');
    return volume;
  }

  toShelfEntry(volume: GoogleBookVolume): ShelfEntry {
    return {
      id: volume.id, kind: 'book', source: 'google_books', name: volume.title,
      russian: '', english: volume.subtitle, image: { original: volume.cover, preview: volume.cover }, poster: volume.cover,
      url: volume.infoLink, description: volume.description, authors: volume.authors, publisher: volume.publisher,
      publishedDate: volume.publishedDate, year: Number(volume.publishedDate?.slice(0, 4)) || undefined,
      genres: volume.categories, pageCount: volume.pageCount, language: volume.language,
      isbn10: volume.isbn10, isbn13: volume.isbn13, googleVolumeId: volume.id,
      localStatus: 'planned', progress: 0, personalRating: null, userTags: [], emotions: {}, bookFormats: [],
    };
  }

  private errorMessage(status: number, body: string): string {
    let detail = '';
    let reason='';
    try { const error=JSON.parse(body)?.error;detail=error?.message??'';reason=error?.errors?.map((item:any)=>item?.reason).filter(Boolean).join(', ')??''; } catch { detail = body.replace(/\s+/g, ' ').slice(0, 240); }
    if (status === 429) {
      const keyHint=this.apiKey().trim()?'Проверьте квоту проекта Google Cloud или повторите позже.':'Добавьте собственный API key в настройках OneMediaLib, чтобы использовать отдельную квоту проекта.';
      return `Google Books вернул 429${reason?` (${reason})`:''}${detail?`: ${detail}`:'.'} ${keyHint}`;
    }
    return `Google Books ответил с кодом ${status}${detail ? `: ${detail}` : '.'}`;
  }

  private async get(path:string):Promise<any>{
    const key=this.apiKey().trim();const requestKey=`${key||'anonymous'}:${path}`;const cached=this.cache.get(requestKey);
    if(cached&&cached.expires>Date.now())return cached.value;
    const pending=this.inFlight.get(requestKey);if(pending)return pending;
    const operation=this.requestWithBackoff(path,key).then(value=>{this.cache.set(requestKey,{expires:Date.now()+5*60_000,value});if(this.cache.size>100)this.cache.delete(this.cache.keys().next().value!);return value;}).finally(()=>this.inFlight.delete(requestKey));
    this.inFlight.set(requestKey,operation);return operation;
  }

  private async requestWithBackoff(path:string,key:string):Promise<any>{
    const url=`${API}${path}${key?`${path.includes('?')?'&':'?'}key=${encodeURIComponent(key)}`:''}`;
    for(let attempt=0;attempt<3;attempt++){
      await this.waitForRequestSlot();
      const response=await requestUrl({url,throw:false});
      if(response.status>=200&&response.status<300){try{return response.json;}catch{throw new Error('Google Books вернул ответ в неожиданном формате.');}}
      if(response.status!==429||attempt===2)throw new Error(this.errorMessage(response.status,response.text));
      const retryAfter=response.headers?.['retry-after']??response.headers?.['Retry-After'];
      const retrySeconds=Number(retryAfter);const wait=Number.isFinite(retrySeconds)&&retrySeconds>0?Math.min(10_000,retrySeconds*1000):Math.min(5_000,650*2**attempt+Math.random()*350);
      await new Promise(resolve=>setTimeout(resolve,wait));
    }
    throw new Error('Google Books временно недоступен.');
  }

  private async waitForRequestSlot(){
    let release!:()=>void;const slot=new Promise<void>(resolve=>{release=resolve;});const previous=this.requestQueue;this.requestQueue=previous.then(()=>slot);await previous;
    try{const delay=Math.max(0,650-(Date.now()-this.lastRequestAt));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));this.lastRequestAt=Date.now();}finally{release();}
  }
}
