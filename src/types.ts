export type MediaKind = 'anime' | 'manga' | 'book';
export type ShikimoriKind = Exclude<MediaKind,'book'>;
export interface EmotionScale { id: string; name: string; description: string; color: string; enabled?: boolean; weight?: number }
export const BUILTIN_EMOTION_SCALES: EmotionScale[] = [
  { id: 'builtin-joy', name: 'Радость', description: 'Положительные эмоции', color: '#eab308', enabled: true, weight: 1 },
  { id: 'builtin-sadness', name: 'Грусть', description: 'Грусть и меланхолия', color: '#60a5fa', enabled: true, weight: 1 },
  { id: 'builtin-cozy', name: 'Уют', description: 'Ощущение тепла и уюта', color: '#f97316', enabled: true, weight: 1 },
];
const BUILTIN_NAMES = new Set(BUILTIN_EMOTION_SCALES.map(scale => scale.name.toLocaleLowerCase('ru')));
export function isBuiltinEmotionScale(scale: EmotionScale): boolean {
  return scale.id.startsWith('builtin-') || BUILTIN_NAMES.has(scale.name.toLocaleLowerCase('ru'));
}
export function ensureBuiltinEmotionScales(scales: EmotionScale[] = []): EmotionScale[] {
  const remaining = [...scales];
  const builtins = BUILTIN_EMOTION_SCALES.map(preset => {
    const index = remaining.findIndex(scale => scale.id === preset.id || scale.name.toLocaleLowerCase('ru') === preset.name.toLocaleLowerCase('ru'));
    const existing = index < 0 ? undefined : remaining.splice(index, 1)[0];
    return { ...preset, id: existing?.id ?? preset.id, weight: existing?.weight ?? preset.weight };
  });
  return [...builtins, ...remaining.filter(scale => !isBuiltinEmotionScale(scale))];
}
export interface ShelfTag { id: string; name: string; color: string; includeInEmotionGraph?: boolean }
export interface ShikiAuthor { id?: number; name: string; russian?: string; url?: string; image?: { original?: string; preview?: string }; roles?: string[] }
export interface ShikiCharacter { id: number; name: string; russian?: string; url?: string; roles?: string[]; image?: { original?: string; preview?: string; x96?: string }; note?: string }
export interface SourceCategory { id?:number|string; mal_id?:number|string|null; name?:string; russian?:string; kind?:string; type?:string }
export interface ShikiItem {
  id: number; kind: ShikimoriKind; name: string; russian?: string; english?: string; image?: { original?: string; preview?: string; x96?: string };
  url?: string; score?: string; status?: string; episodes?: number; chapters?: number; volumes?: number; aired_on?: string; released_on?: string;
  description?: string; studios?: Array<{ name: string }>; publishers?: Array<{ name: string }>;
  genres?: Array<{ name: string } | string>; categoryRecords?: SourceCategory[]; themes?: string[]; demographics?: string[]; genreIds?:string[]; themeIds?:string[]; demographicIds?:string[]; sourceCategories?:string[]; characters?: ShikiCharacter[]; authors?: ShikiAuthor[]; shikimoriDetailsVersion?: number;
  studio?: string;
}
export interface ShelfEntry {
  id: number | string; kind: MediaKind; source: 'shikimori' | 'google_books'; name: string; russian?: string; english?: string;
  image?: { original?: string; preview?: string; x96?: string }; poster?: string; url?: string; score?: string; status?: string;
  episodes?: number; chapters?: number; volumes?: number; aired_on?: string; released_on?: string; description?: string;
  studios?: Array<{ name: string } | string>; publishers?: Array<{ name: string }>; genres?: Array<{ name: string } | string>;
  characters?: ShikiCharacter[]; authors?: Array<ShikiAuthor | string>; studio?: string; shikimoriDetailsVersion?: number; themes?:string[];demographics?:string[];genreIds?:string[];themeIds?:string[];demographicIds?:string[];sourceCategories?:string[];categoryRecords?:SourceCategory[];
  localStatus: string; progress: number; personalRating: number | null; userTags: string[];
  emotions: Record<string, number>; year?: number; notes?: string; volumeProgress?: number | null;
  googleVolumeId?: string; isbn10?: string; isbn13?: string; publisher?: string; publishedDate?: string;
  pageCount?: number; language?: string; bookFormats?: string[];
}
export type CardSection = 'info' | 'progress' | 'emotions' | 'tags' | 'characters' | 'notes';
export interface ShelfSettings { libraryPath: string; scales: EmotionScale[]; tags: ShelfTag[]; shikimoriUsername: string; userAgent: string; googleBooksApiKey?:string; lastKind: MediaKind; sort: string; year: string; cardSections: Record<CardSection, boolean>; selectedGenres: string[]; selectedStudios:string[]; selectedTags: string[]; genreMatch: 'and'|'or'; similarityThreshold: number; standardEmotionShare: number; tagInfluence: number; manualEmotionLinks: string[]; showYaml: boolean }
export const DEFAULT_SETTINGS: ShelfSettings = { libraryPath: 'Медиатека', scales: [], tags:[], shikimoriUsername: '', userAgent: 'OneMediaLib Obsidian plugin/0.1.0', googleBooksApiKey:'', lastKind: 'anime', sort: 'title', year: 'all', cardSections:{info:true,progress:true,emotions:true,tags:true,characters:true,notes:true}, selectedGenres:[], selectedStudios:[], selectedTags:[], genreMatch:'or', similarityThreshold:0.75, standardEmotionShare:0.7, tagInfluence:0.05, manualEmotionLinks:[], showYaml:false };
