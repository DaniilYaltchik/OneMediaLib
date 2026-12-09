import { App, TFile, normalizePath } from 'obsidian';
import { EmotionScale, MediaKind, ShelfEntry, ShelfTag, ShikiCharacter } from './types';
import { normalizeShikimoriImageUrl } from './shikimoriService';
import { CategoryRegistry, OmlCategory } from './categoryRegistry';
type OmlCategoryLike=OmlCategory;

export class VaultRepository {
  private categories?:CategoryRegistry;
  private lastCategoryBackup?:string;
  constructor(private app: App, private root: () => string) {}
  setCategoryRegistry(registry:CategoryRegistry){this.categories=registry}
  hasCategoryUndo(){return Boolean(this.lastCategoryBackup)}
  async countCategoryReferences(id:string,type:'genre'|'theme'|'demographic'){const key=`${type}_ids`;return(await this.all()).filter(row=>{const values=this.app.metadataCache.getFileCache(row.file)?.frontmatter?.[key];return Array.isArray(values)&&values.includes(id)}).length}
  async renameCategoryReferences(id:string,type:'genre'|'theme'|'demographic',oldName:string,newName:string,newType=type){if(oldName===newName&&type===newType)return 0;const key=`${type}_ids`,names=type==='genre'?'genres':`${type}s`,newKey=`${newType}_ids`,newNames=newType==='genre'?'genres':`${newType}s`;const rows=await this.all();const affected=rows.filter(row=>{const fm=this.app.metadataCache.getFileCache(row.file)?.frontmatter;return Array.isArray(fm?.[key])&&fm[key].includes(id)});const snapshots=await Promise.all(affected.map(async row=>({file:row.file,content:await this.app.vault.read(row.file)})));if(!snapshots.length)return 0;const dir=normalizePath(`${this.root()}/Dictionaries/.recovery`);if(!this.app.vault.getAbstractFileByPath(dir))await this.app.vault.createFolder(dir).catch(()=>{});const path=`${dir}/rename-${Date.now()}.json`;await this.app.vault.create(path,JSON.stringify(snapshots.map(x=>({path:x.file.path,content:x.content})),null,2));this.lastCategoryBackup=path;try{for(const row of affected)await this.app.fileManager.processFrontMatter(row.file,fm=>{if(Array.isArray(fm[names]))fm[names]=(fm[names] as string[]).map(name=>name===oldName?newName:name);if(type!==newType){fm[key]=(fm[key] as string[]).filter(value=>value!==id);fm[newKey]=Array.from(new Set([...(Array.isArray(fm[newKey])?fm[newKey] as string[]:[]),id]));const labels=Array.isArray(fm[newNames])?fm[newNames] as string[]:[];fm[newNames]=Array.from(new Set([...labels,newName]));}});return affected.length}catch(error){for(const snapshot of snapshots)await this.app.vault.modify(snapshot.file,snapshot.content);throw error}}
  async normalizeBookCategories(paths:string[]){return this.categories?.normalizeBooks(paths)}
  async genreCatalog(){return (await this.categories?.all()??[]).filter(category=>category.type==='genre')}
  private folder(kind?: MediaKind) { return normalizePath(`${this.root()}/${kind === 'anime' ? 'Аниме' : kind === 'manga' ? 'Манга' : kind === 'book' ? 'Книги' : 'Система'}`); }
  async ensureFolders() { for (const f of [this.root(), this.folder('anime'), this.folder('manga'), this.folder('book'), this.folder()]) if (!this.app.vault.getAbstractFileByPath(f)) await this.app.vault.createFolder(f).catch(() => {}); }
  registryPath(){return normalizePath(`${this.folder()}/ShikiShelf Registry.md`);}
  async readRegistry():Promise<{tags:ShelfTag[];scales:EmotionScale[]}|null>{const file=this.app.vault.getAbstractFileByPath(this.registryPath());if(!(file instanceof TFile))return null;const fm=this.app.metadataCache.getFileCache(file)?.frontmatter;if(fm?.shikishelfRegistry===true)return{tags:Array.isArray(fm.tags)?fm.tags:[],scales:Array.isArray(fm.scales)?fm.scales:[]};const text=await this.app.vault.read(file);const block=text.match(/^---\r?\n([\s\S]*?)\r?\n---/);if(!block||!/^shikishelfRegistry:\s*true\s*$/m.test(block[1]))return null;try{const value=(key:string)=>{const line=block[1].match(new RegExp(`^${key}:\\s*(.+)$`,'m'));return line?JSON.parse(line[1]):[];};return{tags:value('tags'),scales:value('scales')};}catch{return null;}}
  async writeRegistry(registry:{tags:ShelfTag[];scales:EmotionScale[]}){await this.ensureFolders();const path=this.registryPath();const current=await this.readRegistry();if(current&&JSON.stringify(current)===JSON.stringify(registry))return;const file=this.app.vault.getAbstractFileByPath(path);if(file instanceof TFile){await this.app.fileManager.processFrontMatter(file,fm=>{fm.shikishelfRegistry=true;fm.tags=registry.tags;fm.scales=registry.scales;});return;}await this.app.vault.create(path,`---\n${this.yaml({shikishelfRegistry:true,...registry})}\n---\n\n# ShikiShelf: общие настройки метаданных\n\nТеги и эмоциональные шкалы хранятся здесь в YAML и доступны стандартным инструментам Obsidian.\n`);}
  private async backupBeforeSchemaMigration(file:TFile) { const folder=normalizePath(`${this.folder()}/Резервные копии`);if(!this.app.vault.getAbstractFileByPath(folder))await this.app.vault.createFolder(folder);let path=normalizePath(`${folder}/${this.slug(file.basename)} (${new Date().toISOString().replace(/[:.]/g,'-')}).md`);let n=2;while(this.app.vault.getAbstractFileByPath(path))path=normalizePath(`${folder}/${this.slug(file.basename)} (${Date.now()}-${n++}).md`);await this.app.vault.create(path,await this.app.vault.read(file)); }
  private slug(s: string) { return s.normalize('NFKD').replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Без названия'; }
  async all(): Promise<Array<{file:TFile, data:ShelfEntry}>> {
    const files = this.app.vault.getMarkdownFiles().filter(f => f.path.startsWith(`${this.root()}/Аниме/`) || f.path.startsWith(`${this.root()}/Манга/`) || f.path.startsWith(`${this.root()}/Книги/`));
    const result: Array<{file:TFile,data:ShelfEntry}> = [];
    for (const file of files) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if ((fm?.source !== 'shikimori' && fm?.source !== 'google_books') || !(fm.googleVolumeId || fm.externalId)) continue;
      const kind: MediaKind = fm.kind === 'book' || fm.type === 'book' ? 'book' : fm.kind === 'manga' ? 'manga' : 'anime';
      const poster=normalizeShikimoriImageUrl(fm.poster);
      const id=kind==='book'?String(fm.googleVolumeId??fm.externalId):Number(fm.externalId);
      result.push({ file, data: { ...fm, id, kind, name: fm.name ?? file.basename, image: { original: poster, preview: poster }, score: String(fm.score ?? ''), localStatus: fm.localStatus ?? 'planned', progress: Number(fm.progress ?? 0), volumeProgress: fm.volumeProgress == null ? null : Number(fm.volumeProgress), personalRating: fm.personalRating == null ? null : Number(fm.personalRating), userTags: Array.isArray(fm.userTags) ? fm.userTags : [], emotions: fm.emotions ?? {}, genres: Array.isArray(fm.genres) ? fm.genres : [], studios: Array.isArray(fm.studios) ? fm.studios : [], authors: Array.isArray(fm.authors) ? fm.authors : [], characters: Array.isArray(fm.characters) ? fm.characters : [], year: fm.year ? Number(fm.year) : undefined, pageCount:fm.pageCount?Number(fm.pageCount):undefined, bookFormats:Array.isArray(fm.book_formats)?fm.book_formats:[] } as ShelfEntry });
    }
    return result;
  }
  async findDuplicateGroups() {
    const groups = new Map<string, Array<{ file: TFile; data: ShelfEntry }>>();
    for (const row of await this.all()) {
      const key = `${row.data.source}:${row.data.kind}:${row.data.id}`;
      const rows = groups.get(key) ?? []; rows.push(row); groups.set(key, rows);
    }
    return [...groups.values()].filter(rows => rows.length > 1).map(rows => ({ key: `${rows[0].data.source}:${rows[0].data.kind}:${rows[0].data.id}`, title: rows[0].data.russian || rows[0].data.name || rows[0].file.basename, files: rows.map(row => row.file.path) }));
  }
  async findPotentialBookDuplicates(item:ShelfEntry){
    const isbn=new Set([item.isbn10,item.isbn13].filter((value):value is string=>Boolean(value)).map(value=>value.replace(/[-\s]/g,'')));
    if(!isbn.size)return [];
    return (await this.all()).filter(row=>row.data.kind==='book'&&row.data.source==='google_books'&&String(row.data.googleVolumeId??row.data.id)!==String(item.googleVolumeId??item.id)&&[row.data.isbn10,row.data.isbn13].filter(Boolean).some(value=>isbn.has(String(value).replace(/[-\s]/g,''))));
  }
  async upsert(item: ShelfEntry, options: { syncProfileRate?: boolean } = {}): Promise<TFile> {
    await this.ensureFolders();
    if(item.source==='google_books'&&this.categories){const result=await this.categories.normalizeBooks(item.sourceCategories??(item.genres??[]).map(x=>typeof x==='string'?x:x.name));item.sourceCategories=result.sourceCategories;item.genres=result.categories.filter(x=>x.type==='genre').map(x=>x.name);item.themes=result.categories.filter(x=>x.type==='theme').map(x=>x.name);item.demographics=result.categories.filter(x=>x.type==='demographic').map(x=>x.name);item.genreIds=result.categories.filter(x=>x.type==='genre').map(x=>x.id);item.themeIds=result.categories.filter(x=>x.type==='theme').map(x=>x.id);item.demographicIds=result.categories.filter(x=>x.type==='demographic').map(x=>x.id);}
    if(item.source==='shikimori'&&this.categories&&item.categoryRecords){const records=await this.categories.recordShikimori(item.categoryRecords,item.kind);item.genres=records.filter(x=>x.type==='genre').map(x=>x.name);item.themes=records.filter(x=>x.type==='theme').map(x=>x.name);item.demographics=records.filter(x=>x.type==='demographic').map(x=>x.name);item.genreIds=records.filter(x=>x.type==='genre').map(x=>x.id);item.themeIds=records.filter(x=>x.type==='theme').map(x=>x.id);item.demographicIds=records.filter(x=>x.type==='demographic').map(x=>x.id);}
    const existing = (await this.all()).filter(x => x.data.source === item.source && x.data.id === item.id && x.data.kind === item.kind).sort((a, b) => a.file.path.localeCompare(b.file.path))[0];
    const poster = item.image?.original ?? item.image?.preview ?? '';
    if (existing) {
      const previous=this.app.metadataCache.getFileCache(existing.file)?.frontmatter;
      if(previous?.shikishelf!==true)await this.backupBeforeSchemaMigration(existing.file);
      await this.app.fileManager.processFrontMatter(existing.file, fm => {
        const personal = { localStatus: fm.localStatus, progress: fm.progress, volumeProgress:fm.volumeProgress, personalRating: fm.personalRating, userTags: fm.userTags, emotions: fm.emotions, characters:fm.characters, studio:fm.studio, studios:fm.studios, authors:fm.authors, book_formats:fm.book_formats };
        Object.assign(fm, this.frontmatter(item, poster));
        for (const [key,value] of Object.entries(personal)) {
          if (value === undefined) continue;
          if (options.syncProfileRate && ['localStatus','progress','volumeProgress','personalRating'].includes(key)) continue;
          if (key === 'characters' && item.characters?.length) continue;
          if ((key === 'studio' || key === 'studios') && (item.studios?.length || item.publishers?.length)) continue;
          if (key === 'authors' && item.authors !== undefined) continue;
          fm[key] = value;
        }
        if(item.characters?.length&&Array.isArray(personal.characters))fm.characters=this.mergeCharacters(personal.characters as any[],fm.characters??[]);
      });
      return existing.file;
    }
    const folder = this.folder(item.kind); const base = this.slug(item.russian || item.name); let path = `${folder}/${base}.md`; let n = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = `${folder}/${base} (${n++}).md`;
    const fm = this.frontmatter(item, poster);
    const body = `\`\`\`shikishelf-card\n${item.kind}:${item.id}\n\`\`\`\n\n<!-- shikishelf-notes -->\n`;
    return this.app.vault.create(path, `---\n${this.yaml(fm)}\n---\n\n${body}`);
  }
  async updateProfileRate(file:TFile,entry:Pick<ShelfEntry,'localStatus'|'progress'|'volumeProgress'|'personalRating'>,detailsPending=false){
    await this.app.fileManager.processFrontMatter(file,fm=>{fm.localStatus=entry.localStatus;fm.progress=entry.progress;fm.volumeProgress=entry.volumeProgress;fm.personalRating=entry.personalRating;if(detailsPending)fm.shikimoriDetailsVersion=0;});
  }
  async updateCharacters(file:TFile,characters:ShikiCharacter[]) {
    if(!characters.length)return;
    await this.app.fileManager.processFrontMatter(file,fm=>{fm.characters=this.mergeCharacters(Array.isArray(fm.characters)?fm.characters:[],characters);});
  }
  async mergeCategoryReferences(oldId:string,newId:string,type:'genre'|'theme'|'demographic',oldName:string,newName:string):Promise<number>{
    const key=type==='genre'?'genre':type==='theme'?'theme':'demographic';const idsKey=`${key}_ids`,namesKey=key==='genre'?'genres':`${key}s`;const rows=await this.all();const affected=rows.filter(row=>{const fm=this.app.metadataCache.getFileCache(row.file)?.frontmatter;return Array.isArray(fm?.[idsKey])&&fm[idsKey].includes(oldId)});if(!affected.length)return 0;
    const backupDir=normalizePath(`${this.root()}/Dictionaries/.recovery`);if(!this.app.vault.getAbstractFileByPath(backupDir))await this.app.vault.createFolder(backupDir).catch(()=>{});const id=`merge-${Date.now()}`;const snapshots=await Promise.all(affected.map(async row=>({path:row.file.path,content:await this.app.vault.read(row.file)})));const backupPath=`${backupDir}/${id}.json`;const backup=this.app.vault.getAbstractFileByPath(backupPath);if(backup)throw new Error('Файл резервной копии уже существует.');await this.app.vault.create(backupPath,JSON.stringify({id,sourceId:oldId,targetId:newId,type,snapshots},null,2));this.lastCategoryBackup=backupPath;
    try{for(const row of affected)await this.app.fileManager.processFrontMatter(row.file,fm=>{const ids=Array.isArray(fm[idsKey])?fm[idsKey] as string[]:[];if(!ids.includes(oldId))return;fm[idsKey]=Array.from(new Set(ids.map(value=>value===oldId?newId:value)));const names=Array.isArray(fm[namesKey])?fm[namesKey] as string[]:[];fm[namesKey]=Array.from(new Set(names.map(value=>value===oldName?newName:value)));});return affected.length;}catch(error){for(const snapshot of snapshots){const file=this.app.vault.getAbstractFileByPath(snapshot.path);if(file instanceof TFile)await this.app.vault.modify(file,snapshot.content)}throw error}
  }
  async undoLastCategoryMerge(){if(!this.lastCategoryBackup)throw new Error('В этой сессии нет недавнего объединения для отката.');const backup=this.app.vault.getAbstractFileByPath(this.lastCategoryBackup);if(!(backup instanceof TFile))throw new Error('Файл резервной копии не найден.');const data=JSON.parse(await this.app.vault.read(backup)) as {snapshots:Array<{path:string;content:string}>};for(const item of data.snapshots){const file=this.app.vault.getAbstractFileByPath(item.path);if(file instanceof TFile)await this.app.vault.modify(file,item.content)}this.lastCategoryBackup=undefined;}
  async migrateCategoryProperties():Promise<number>{if(!this.categories)return 0;const rows=await this.all();const snapshots:{file:TFile;content:string}[]=[];for(const row of rows){const fm=this.app.metadataCache.getFileCache(row.file)?.frontmatter;if(fm?.genre_ids||fm?.theme_ids||fm?.demographic_ids)continue;snapshots.push({file:row.file,content:await this.app.vault.read(row.file)})}if(!snapshots.length)return 0;const dir=normalizePath(`${this.root()}/Dictionaries/.recovery`);if(!this.app.vault.getAbstractFileByPath(dir))await this.app.vault.createFolder(dir).catch(()=>{});const backupPath=`${dir}/migration-${Date.now()}.json`;await this.app.vault.create(backupPath,JSON.stringify(snapshots.map(x=>({path:x.file.path,content:x.content})),null,2));try{for(const {file} of snapshots){const fm=this.app.metadataCache.getFileCache(file)?.frontmatter;if(!fm)continue;let categories:OmlCategoryLike[]=[];if(fm.source==='google_books'){const result=await this.categories.normalizeBooks(Array.isArray(fm.sourceCategories)?fm.sourceCategories.filter((x:unknown):x is string=>typeof x==='string'):Array.isArray(fm.genres)?fm.genres.filter((x:unknown):x is string=>typeof x==='string'):[]);categories=result.categories}else{const records=Array.isArray(fm.sourceCategories)?fm.sourceCategories:[];if(records.length)categories=await this.categories.recordShikimori(records,file.path.includes('/Манга/')?'manga':'anime');else categories=(await this.categories.all()).filter(category=>Array.isArray(fm.genres)&&fm.genres.some((name:unknown)=>typeof name==='string'&&(category.name===name||category.aliases.includes(name))))}await this.app.fileManager.processFrontMatter(file,frontmatter=>{const genre=categories.filter(x=>x.type==='genre'),theme=categories.filter(x=>x.type==='theme'),demo=categories.filter(x=>x.type==='demographic');frontmatter.genres=genre.map(x=>x.name);frontmatter.themes=theme.map(x=>x.name);frontmatter.demographics=demo.map(x=>x.name);frontmatter.genre_ids=genre.map(x=>x.id);frontmatter.theme_ids=theme.map(x=>x.id);frontmatter.demographic_ids=demo.map(x=>x.id)})}return snapshots.length}catch(error){for(const snapshot of snapshots)await this.app.vault.modify(snapshot.file,snapshot.content);throw error}}
  private mergeCharacters(existing:any[],incoming:ShikiCharacter[]):ShikiCharacter[] {
    const byId=new Map(existing.filter(character=>character?.id!=null).map(character=>[String(character.id),character]));
    const incomingIds=new Set(incoming.map(character=>String(character.id)));
    const refreshed=incoming.map(character=>{const previous=byId.get(String(character.id));return previous?{...previous,...character,note:previous.note??character.note}:character;});
    const retained=existing.filter(character=>character?.id==null||!incomingIds.has(String(character.id)));
    return [...refreshed,...retained];
  }
  private frontmatter(item: ShelfEntry, poster: string) {
    const genres=(item.genres??[]).map(value=>typeof value==='string'?value:value.name).filter(Boolean);
    if(item.source==='google_books')return{shikishelf:true,type:'book',source:'google_books',kind:'book',externalId:item.googleVolumeId??String(item.id),googleVolumeId:item.googleVolumeId??String(item.id),name:item.name,russian:item.russian??'',english:item.english??'',poster:poster||'',url:item.url??'',authors:(item.authors??[]).map(author=>typeof author==='string'?author:author.russian||author.name).filter(Boolean),publisher:item.publisher??'',publishedDate:item.publishedDate??'',year:item.year,genres,themes:item.themes??[],demographics:item.demographics??[],genre_ids:item.genreIds??[],theme_ids:item.themeIds??[],demographic_ids:item.demographicIds??[],sourceCategories:item.sourceCategories??[],description:item.description??'',pageCount:item.pageCount??null,language:item.language??'',isbn10:item.isbn10??'',isbn13:item.isbn13??'',book_formats:item.bookFormats??[],localStatus:item.localStatus||'planned',progress:item.progress??0,personalRating:item.personalRating??null,emotions:item.emotions??{},userTags:item.userTags??[]};
    const studios=(item.studios?.map(value=>typeof value==='string'?value:value.name).filter(Boolean) ?? item.publishers?.map(value=>value.name).filter(Boolean) ?? []);
    const authors=item.authors??[];
    return { shikishelf:true, source:'shikimori', externalId:item.id, kind:item.kind, name:item.name, russian:item.russian ?? '', english:item.english ?? '', poster, url:item.url ? (item.url.startsWith('http')?item.url:`https://shikimori.one${item.url}`) : `https://shikimori.one/${item.kind}/${item.id}`, year:item.year ?? (item.aired_on ? Number(item.aired_on.slice(0,4)) : undefined), airedOn:item.aired_on ?? '', releasedOn:item.released_on ?? '', score:item.score ?? '', status:item.status ?? '', description:item.description ?? '', studio:studios.join(', '), studios, authors, genres, themes:item.themes??[],demographics:item.demographics??[],genre_ids:item.genreIds??[],theme_ids:item.themeIds??[],demographic_ids:item.demographicIds??[],sourceCategories:item.categoryRecords??[],characters:item.characters ?? [], ...(item.shikimoriDetailsVersion === undefined ? {} : {shikimoriDetailsVersion:item.shikimoriDetailsVersion}), episodes:item.episodes ?? null, chapters:item.chapters ?? null, volumes:item.volumes ?? null, localStatus:item.localStatus || 'planned', progress:item.progress ?? 0, volumeProgress:item.volumeProgress ?? null, personalRating:item.personalRating ?? null, emotions:item.emotions ?? {}, userTags:item.userTags ?? [] };
  }
  private yaml(o: Record<string,any>) { const lines:string[]=[]; for(const [k,v] of Object.entries(o)) { if(v===undefined) continue; lines.push(`${k}: ${JSON.stringify(v)}`); } return lines.join('\n'); }
}
