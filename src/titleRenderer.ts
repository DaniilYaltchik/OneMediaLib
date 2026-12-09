import { App, parseYaml, setIcon, TFile } from 'obsidian';
import { DEFAULT_SETTINGS, MediaKind, ShelfEntry, ShelfSettings, ShikimoriKind } from './types';
import { VaultRepository } from './vaultRepository';
import { isMainShikimoriCharacter, normalizeShikimoriImageUrl, ShikimoriService } from './shikimoriService';
import { TagManager } from './tagManager';
import { ManualLinkModal } from './emotionGraphView';

const NOTES_MARKER = '<!-- shikishelf-notes -->';
function readPersonalNotes(content: string): string {
  const marker = content.indexOf(NOTES_MARKER);
  if (marker >= 0) return content.slice(marker + NOTES_MARKER.length).trim();
  const heading = /^## Личные впечатления\s*$/m.exec(content);
  if (!heading) return '';
  const rest = content.slice(heading.index + heading[0].length);
  const related = /^## Связанные заметки\s*$/m.exec(rest);
  return (related ? rest.slice(0, related.index) : rest).trim();
}
function replacePersonalNotes(content: string, value: string): string {
  const marker = content.indexOf(NOTES_MARKER);
  if (marker >= 0) return `${content.slice(0, marker)}${NOTES_MARKER}\n${value}\n`;
  const heading = /^## Личные впечатления\s*$/m.exec(content);
  if (!heading) return `${content.trimEnd()}\n\n${NOTES_MARKER}\n${value}\n`;
  const prefix = content.slice(0, heading.index).trimEnd();
  const rest = content.slice(heading.index + heading[0].length);
  const related = /^## Связанные заметки\s*$/m.exec(rest);
  const relatedBlock = related ? rest.slice(related.index).trimStart() : '';
  return `${prefix}\n\n${NOTES_MARKER}\n${value}${relatedBlock ? `\n\n${relatedBlock}` : ''}\n`;
}
function uniqueCharacters(values: any[]): any[] {
  const chars = new Map<string, any>();
  for (const value of values) {
    const key = value?.id != null ? String(value.id) : `${value?.name ?? ''}:${value?.russian ?? ''}`;
    if (!key || key === ':') continue;
    const previous = chars.get(key);
    chars.set(key, previous ? { ...previous, ...value, roles: Array.from(new Set([...(previous.roles ?? []), ...(value.roles ?? [])])) } : value);
  }
  return [...chars.values()];
}
function labelStatus(value: string): string { return ({ planned: 'В планах', watching: 'Смотрю / читаю', completed: 'Завершено', on_hold: 'Отложено', dropped: 'Брошено', rewatching: 'Пересматриваю', rereading: 'Перечитываю' } as Record<string, string>)[value] ?? value; }

export class TitleRenderer {
  private tags: TagManager;
  private characterRefreshAttempts = new Set<string>();
  constructor(private app: App, private storage: VaultRepository, private api: ShikimoriService, private settings: () => ShelfSettings, private save: () => Promise<void>, private showSimilar:(kind:MediaKind,id:number|string)=>void=()=>{}) { this.tags = new TagManager(settings, save); }

  async render(el: HTMLElement, source: string, sourcePath?: string) {
    const separator=source.indexOf(':');const kind=source.slice(0,separator).trim();const idText=source.slice(separator+1).trim();const id=kind==='book'?idText:Number(idText);
    let found = (await this.storage.all()).find(row => row.data.kind === kind && String(row.data.id) === String(id));
    // A just-created note can reach the codeblock processor before Obsidian indexes its YAML.
    // Read the source note directly as a fallback so the first render doesn't depend on cache timing.
    if (!found && sourcePath) {
      const file = this.app.vault.getAbstractFileByPath(sourcePath);
      if (file instanceof TFile) {
        try {
          const text = await this.app.vault.read(file);
          const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
          if (match) {
            const fm = parseYaml(match[1]);
            const fmKind = fm?.kind === 'book' || fm?.type === 'book' ? 'book' : fm?.kind === 'manga' ? 'manga' : 'anime';
            const fmId = fmKind === 'book' ? fm.googleVolumeId ?? fm.externalId : fm.externalId;
            if ((fm?.source === 'shikimori' || fm?.source === 'google_books') && fmKind === kind && String(fmId) === String(id)) {
              const poster = normalizeShikimoriImageUrl(fm.poster);
              found = { file, data: { ...fm, id, kind, source: fm.source, name: fm.name ?? file.basename, image: { original: poster, preview: poster } } as ShelfEntry };
            }
          }
        } catch (error) { console.warn('OneMediaLib: could not read card frontmatter directly', error); }
      }
    }
    if (!found) { el.setText('Запись OneMediaLib не найдена.'); return; }
    let data:any=found.data;
    const characters=Array.isArray(data.characters)?data.characters:[];
    const hasMain=characters.some(isMainShikimoriCharacter);
    const hasPoster=characters.some((character:any)=>isMainShikimoriCharacter(character)&&Boolean(character.image?.original||character.image?.preview||character.image?.x96));
    if(data.kind!=='book'&&this.settings().cardSections?.characters!==false&&(!hasMain||!hasPoster)&&!this.characterRefreshAttempts.has(found.file.path)){
      this.characterRefreshAttempts.add(found.file.path);
      try{const main=await this.api.mainCharacters(kind as ShikimoriKind,Number(id));data={...data,characters:main};if(main.length)await this.storage.updateCharacters(found.file,main);}catch{data={...data,characters:[]};}
    }
    this.draw(el, found.file, data);
  }

  private draw(el: HTMLElement, file: TFile, frontmatterOverride?:any) {
    el.empty();
    const fm = frontmatterOverride ?? this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) return;
    el.addClass('ss-detail');
    el.closest('.markdown-preview-view')?.addClass('ss-shikishelf-note');
    const enabled = { ...DEFAULT_SETTINGS.cardSections, ...this.settings().cardSections };
    const section = (key: 'info' | 'emotions' | 'tags' | 'characters' | 'notes', title: string) => enabled[key] ? el.createDiv({ cls: `ss-section ss-section-${key}` }) : null;

    if (enabled.info) this.drawInfo(el, file, fm);
    if (enabled.emotions) this.drawEmotions(el, file, fm, section('emotions', 'Эмоциональный профиль')!);
    if (enabled.tags) this.drawTags(el, file, fm, section('tags', 'Мои теги')!);
    // Notes intentionally precede the character gallery.
    if (enabled.notes) this.drawNotes(el, file, section('notes', 'Личные заметки')!);
    if (enabled.characters&&fm.kind!=='book') this.drawCharacters(el, fm, section('characters', 'Персонажи')!);
  }

  private drawInfo(root: HTMLElement, file: TFile, fm: any) {
    if(fm.kind==='book'){this.drawBookInfo(root,file,fm);return;}
    const info = root.createDiv({ cls: 'ss-section ss-section-info ss-info-section' });
    info.createEl('h3', { text: 'Основная информация' });
    const top = info.createDiv({ cls: 'ss-detail-top' });
    const poster = top.createDiv({ cls: 'ss-detail-poster' });
    const title = fm.russian || fm.name || file.basename;
    const posterUrl = normalizeShikimoriImageUrl(fm.poster);
    if (posterUrl) {
      const img = poster.createEl('img', { attr: { src: posterUrl, alt: title, loading: 'lazy' } });
      img.onerror = () => { img.remove(); this.posterFallback(poster, title); };
    } else this.posterFallback(poster, title);
    const main = top.createDiv({ cls: 'ss-detail-main' });
    main.createEl('h2', { text: title });
    if (fm.name && fm.name !== fm.russian) main.createDiv({ cls: 'ss-alias', text: `Оригинальное название: ${fm.name}` });
    if (fm.english && fm.english !== fm.name && fm.english !== fm.russian) main.createDiv({ cls: 'ss-alias', text: `Альтернативное название: ${fm.english}` });
    const kind = fm.kind === 'manga' ? 'Манга' : 'Аниме';
    main.createDiv({ cls: 'ss-meta-line ss-info-type-year', text: `${kind} · ${fm.year ?? '—'}` });
    const authors = Array.isArray(fm.authors) ? fm.authors : [];
    const uniqueAuthors = new Map<string, any>();
    authors.forEach((author: any) => { const key = author?.id != null ? String(author.id) : String(author?.russian || author?.name || ''); if (key && !uniqueAuthors.has(key)) uniqueAuthors.set(key, author); });
    const authorNames = [...uniqueAuthors.values()].map(author => author?.russian || author?.name).filter(Boolean);
    this.metadataLine(main, 'Автор оригинала', authorNames.length ? authorNames.join(', ') : '—');

    const scoreRow = main.createDiv({ cls: 'ss-rating-row ss-info-rating' });
    scoreRow.createSpan({ text: `★ ${fm.score || '—'} ` });
    const titleUrl = typeof fm.url === 'string' && fm.url ? fm.url : `https://shikimori.one/${fm.kind === 'manga' ? 'mangas' : 'animes'}/${fm.externalId}`;
    scoreRow.createEl('a', { text: 'Shikimori', attr: { href: titleUrl, target: '_blank', rel: 'noopener' } });
    scoreRow.createSpan({ cls: 'ss-personal-rating-label', text: ' · Моя оценка: ' });
    const rating = scoreRow.createEl('input', { attr: { type: 'number', min: '1', max: '10', step: '1', value: fm.personalRating == null ? '' : String(fm.personalRating), placeholder: '—', 'aria-label': 'Моя оценка от 1 до 10' } });
    scoreRow.createSpan({ cls: 'ss-rating-out-of', text: '/10' });
    rating.onchange = () => void this.app.fileManager.processFrontMatter(file, frontmatter => {
      if (!rating.value) { frontmatter.personalRating = null; return; }
      frontmatter.personalRating = Math.max(1, Math.min(10, Math.round(Number(rating.value))));
      rating.value = String(frontmatter.personalRating);
    });

    const studioNames = Array.isArray(fm.studios) ? fm.studios.map((studio: any) => typeof studio === 'string' ? studio : studio?.name).filter(Boolean) : [];
    const studioText = fm.studio || studioNames.join(', ');
    if (studioText) this.metadataLine(main, 'Студия', studioText);

    const genres = Array.isArray(fm.genres) ? [...new Set(fm.genres.map((genre: any) => typeof genre === 'string' ? genre : genre?.russian || genre?.name).filter(Boolean))] as string[] : [];
    if (genres.length) {
      const chips = main.createDiv({ cls: 'ss-chip-row ss-genre-row' });
      genres.forEach(genre => {
        const chip = chips.createEl('button', { cls: 'ss-chip ss-genre-chip', text: genre, attr: { type: 'button', 'aria-label': `Показать произведения жанра ${genre}` } });
        chip.onclick = () => window.dispatchEvent(new CustomEvent('shikishelf-filter-genre', { detail: { genre, kind: fm.kind === 'manga' ? 'manga' : 'anime' } }));
      });
    }

    const relationActions=main.createDiv({cls:'ss-relation-actions'});
    const createLink=relationActions.createEl('button',{text:'Создать связь',attr:{type:'button'}});
    createLink.onclick=()=>new ManualLinkModal(this.app,this.storage,this.settings,this.save,{...fm,id:fm.kind==='book'?String(fm.googleVolumeId??fm.externalId):Number(fm.externalId),kind:fm.kind==='book'?'book':fm.kind==='manga'?'manga':'anime',source:fm.source,name:fm.name??file.basename} as ShelfEntry).open();
    const showSimilar=relationActions.createEl('button',{text:'Показать похожее',attr:{type:'button'}});
    showSimilar.onclick=()=>this.showSimilar(fm.kind==='book'?'book':fm.kind==='manga'?'manga':'anime',fm.kind==='book'?String(fm.googleVolumeId??fm.externalId):Number(fm.externalId));

    this.drawProgress(main, file, fm);
    this.drawDescription(info,String(fm.description||'').replace(/\[\/?(?:b|i|u|s|url|character|person|anime|manga)[^\]]*\]/gi,'').replace(/<[^>]*>/g,'').slice(0,3000));
  }

  private drawBookInfo(root:HTMLElement,file:TFile,fm:any){
    const info=root.createDiv({cls:'ss-section ss-section-info ss-info-section'});info.createEl('h3',{text:'Основная информация'});
    const top=info.createDiv({cls:'ss-detail-top'});const poster=top.createDiv({cls:'ss-detail-poster'});const title=fm.name||file.basename;
    const posterUrl=normalizeShikimoriImageUrl(fm.poster);if(posterUrl){const img=poster.createEl('img',{attr:{src:posterUrl,alt:title,loading:'lazy'}});img.onerror=()=>{img.remove();this.posterFallback(poster,title);};}else this.posterFallback(poster,title);
    const main=top.createDiv({cls:'ss-detail-main'});main.createEl('h2',{text:title});if(fm.english)main.createDiv({cls:'ss-alias',text:fm.english});
    main.createDiv({cls:'ss-meta-line ss-info-type-year',text:`Книга · ${fm.year??fm.publishedDate??'Год не указан'}`});
    const authors=Array.isArray(fm.authors)?fm.authors.map((author:any)=>typeof author==='string'?author:author?.russian||author?.name).filter(Boolean):[];
    if(authors.length)this.metadataLine(main,'Автор(ы)',authors.join(', '));
    if(fm.publisher)this.metadataLine(main,'Издательство',fm.publisher);
    if(fm.publishedDate)this.metadataLine(main,'Дата публикации',fm.publishedDate);
    if(fm.isbn10)this.metadataLine(main,'ISBN-10',fm.isbn10);
    if(fm.isbn13)this.metadataLine(main,'ISBN-13',fm.isbn13);
    if(fm.language)this.metadataLine(main,'Язык',fm.language);
    if(fm.pageCount)this.metadataLine(main,'Страниц',String(fm.pageCount));
    const rating=main.createDiv({cls:'ss-rating-row ss-info-rating'});rating.createSpan({cls:'ss-personal-rating-label',text:'Моя оценка: '});
    const score=rating.createEl('input',{attr:{type:'number',min:'1',max:'10',step:'1',value:fm.personalRating==null?'':String(fm.personalRating),placeholder:'—','aria-label':'Моя оценка от 1 до 10'}});rating.createSpan({cls:'ss-rating-out-of',text:'/10'});
    score.onchange=()=>void this.app.fileManager.processFrontMatter(file,frontmatter=>{frontmatter.personalRating=score.value?Math.max(1,Math.min(10,Math.round(Number(score.value)))):null;score.value=frontmatter.personalRating==null?'':String(frontmatter.personalRating);});
    if(fm.url){const link=main.createEl('a',{text:'Google Books',attr:{href:fm.url,target:'_blank',rel:'noopener'}});link.addClass('ss-book-link');}
    const categories=Array.isArray(fm.genres)?fm.genres.map((genre:any)=>typeof genre==='string'?genre:genre?.name).filter(Boolean):[];
    const categoryRow=main.createDiv({cls:'ss-chip-row ss-genre-row'});categories.forEach((genre:string)=>{const chip=categoryRow.createEl('button',{cls:'ss-chip ss-genre-chip',text:genre,attr:{type:'button','aria-label':`Показать книги категории ${genre}`}});chip.onclick=()=>window.dispatchEvent(new CustomEvent('shikishelf-filter-genre',{detail:{genre,kind:'book'}}));});this.drawInlineTagPicker(categoryRow,file,fm);
    const actions=main.createDiv({cls:'ss-relation-actions'});
    actions.createEl('button',{text:'Создать связь',attr:{type:'button'}}).onclick=()=>new ManualLinkModal(this.app,this.storage,this.settings,this.save,{...fm,id:String(fm.googleVolumeId??fm.externalId),kind:'book',source:'google_books',name} as ShelfEntry).open();
    actions.createEl('button',{text:'Показать похожее',attr:{type:'button'}}).onclick=()=>this.showSimilar('book',String(fm.googleVolumeId??fm.externalId));
    this.drawBookFormats(main,file,fm);
    this.drawBookProgress(main,file,fm);
    if(fm.description)this.drawDescription(info,String(fm.description).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,3000));
  }

  private drawBookFormats(parent:HTMLElement,file:TFile,fm:any){
    const box=parent.createDiv({cls:'ss-book-formats'});box.createEl('strong',{text:'Формат'});
    const values:Array<[string,string]>=[['audio','Аудиоверсия'],['ebook','Электронная книга'],['paper','Бумажная книга']];
    const chosen=new Set<string>(Array.isArray(fm.book_formats)?fm.book_formats:[]);
    values.forEach(([value,label])=>{const row=box.createEl('label',{cls:'ss-book-format'});const input=row.createEl('input',{attr:{type:'checkbox',value}});input.checked=chosen.has(value);row.createSpan({text:label});input.onchange=()=>{if(input.checked)chosen.add(value);else chosen.delete(value);void this.app.fileManager.processFrontMatter(file,frontmatter=>frontmatter.book_formats=[...chosen]);};});
  }

  private drawBookProgress(parent:HTMLElement,file:TFile,fm:any){
    const row=parent.createDiv({cls:'ss-status-row'});row.createEl('span',{cls:'ss-status-label',text:'Мой статус'});
    const select=row.createEl('select',{cls:'ss-status-select',attr:{'aria-label':'Статус чтения книги'}});
    [['planned','Запланировано'],['watching','Читаю'],['completed','Завершено'],['on_hold','Отложено'],['dropped','Брошено']].forEach(([value,label])=>select.createEl('option',{value,text:label}));
    select.value=fm.localStatus??'planned';select.onchange=()=>void this.app.fileManager.processFrontMatter(file,frontmatter=>frontmatter.localStatus=select.value);
    const pages=Number(fm.pageCount)||0;if(pages>0)this.progressCounter(parent,file,'progress','Страницы',Math.max(0,Number(fm.progress)||0),pages);
  }

  private metadataLine(parent: HTMLElement, label: string, value: string) {
    const row = parent.createDiv({ cls: 'ss-meta-line ss-metadata-value' }); row.createEl('strong', { text: `${label}: ` }); row.createSpan({ text: value });
  }

  private posterFallback(parent: HTMLElement, title: string) { parent.createDiv({ cls: 'ss-no-poster', text: title }); }

  private drawDescription(parent:HTMLElement,text:string){if(!text.trim())return;const box=parent.createDiv({cls:'ss-description-box'});const description=box.createDiv({cls:'ss-description is-collapsed'});description.setText(text);const toggle=box.createEl('button',{cls:'ss-description-toggle',text:'Показать полностью',attr:{type:'button'}});toggle.onclick=()=>{const expanded=description.hasClass('is-expanded');description.toggleClass('is-expanded',!expanded);description.toggleClass('is-collapsed',expanded);toggle.setText(expanded?'Показать полностью':'Свернуть');}}

  private drawProgress(parent: HTMLElement, file: TFile, fm: any) {
    const statusRow = parent.createDiv({ cls: 'ss-status-row' });
    statusRow.createEl('span', { cls: 'ss-status-label', text: 'Мой статус' });
    const status = statusRow.createEl('select', { cls: 'ss-status-select', attr: { 'aria-label': 'Статус просмотра или чтения' } });
    const options: Array<[string, string]> = [['planned', 'В планах'], ['watching', 'Смотрю / читаю'], ['completed', 'Завершено'], ['on_hold', 'Отложено'], ['dropped', 'Брошено'], ['rewatching', 'Пересматриваю'], ['rereading', 'Перечитываю']];
    options.forEach(([value, text]) => status.createEl('option', { value, text })); status.value = fm.localStatus ?? 'planned';
    status.onchange = () => void this.app.fileManager.processFrontMatter(file, frontmatter => frontmatter.localStatus = status.value);
    const isManga = fm.kind === 'manga';
    const countLabel = isManga ? 'Главы' : 'Серии';
    const total = Number(isManga ? fm.chapters : fm.episodes) || 0;
    const progress = Math.max(0, Number(fm.progress) || 0);
    const row = parent.createDiv({ cls: 'ss-progress-summary' });
    // The visible bar tracks episodes/chapters; if that total is unknown, use volume progress when it exists.
    const barValue = isManga && !total && Number(fm.volumes) > 0 ? Number(fm.volumeProgress) || 0 : progress;
    const barTotal = isManga && !total && Number(fm.volumes) > 0 ? Number(fm.volumes) : total;
    const bar = parent.createDiv({ cls: 'ss-progress-track', attr: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(barTotal || 1), 'aria-valuenow': String(Math.min(barValue, barTotal || barValue)) } });
    const fill = bar.createDiv({ cls: 'ss-progress-fill' }); fill.style.width = `${barTotal ? Math.min(100, barValue / barTotal * 100) : 0}%`;
    this.progressCounter(row, file, 'progress', countLabel, progress, total, value => {
      if (isManga && !total && Number(fm.volumes) > 0) return;
      fill.style.width = `${total ? Math.min(100, value / total * 100) : 0}%`;
      bar.setAttribute('aria-valuenow', String(total ? Math.min(value, total) : value));
    });
    if (isManga && Number(fm.volumes) > 0) this.progressCounter(row, file, 'volumeProgress', 'Тома', Math.max(0, Number(fm.volumeProgress) || 0), Number(fm.volumes), value => {
      if (total) return;
      fill.style.width = `${Math.min(100, value / Number(fm.volumes) * 100)}%`;
      bar.setAttribute('aria-valuemax', String(fm.volumes)); bar.setAttribute('aria-valuenow', String(Math.min(value, Number(fm.volumes))));
    });
  }

  private progressCounter(parent: HTMLElement, file: TFile, key: string, label: string, current: number, total: number, update?: (value: number) => void): HTMLInputElement {
    const row = parent.createDiv({ cls: 'ss-progress-counter' }); row.createSpan({ text: label });
    const input = row.createEl('input', { attr: { type: 'number', min: '0', ...(total ? { max: String(total) } : {}), step: '1', value: String(current), 'aria-label': `${label}: прогресс` } });
    const totalText = total ? ` / ${total}` : '';
    row.createSpan({ cls: 'ss-progress-total', text: totalText });
    input.onchange = () => {
      const value = Math.max(0, Math.floor(Number(input.value) || 0));
      const safeValue = total ? Math.min(value, total) : value;
      input.value = String(safeValue);
      update?.(safeValue);
      void this.app.fileManager.processFrontMatter(file, frontmatter => frontmatter[key] = safeValue);
    };
    return input;
  }

  private drawEmotions(root: HTMLElement, file: TFile, fm: any, emotional: HTMLElement) {
    emotional.createEl('h3', { text: 'Эмоциональный профиль' });
    const chart = emotional.createDiv({ cls: 'ss-emotion-graph' });
    const bars = chart.createDiv({ cls: 'ss-emotion-bars' });
    for (const scale of this.settings().scales.filter(item => item.enabled !== false)) {
      const rawValue = fm.emotions?.[scale.id]; const value = rawValue == null || rawValue === '' ? null : Number(rawValue); const numericValue = value !== null && Number.isFinite(value) ? Math.max(0, Math.min(10, value)) : 0; const row = bars.createDiv({ cls: 'ss-emotion-row' });
      row.createDiv({ cls: 'ss-emotion-label', text: scale.name });
      const track = row.createDiv({ cls: 'ss-emotion-track' }); track.style.setProperty('--ss-scale-color', scale.color);
      const fill = track.createDiv({ cls: 'ss-emotion-fill' }); fill.style.width = `${numericValue * 10}%`;
      const slider = row.createEl('input', { attr: { type: 'range', min: '0', max: '10', value: String(numericValue), 'aria-label': scale.name } });
      const output = row.createSpan({ cls: 'ss-emotion-value', text: value !== null && Number.isFinite(value) ? String(value) : '0' });
      slider.oninput = () => { output.setText(slider.value); fill.style.width = `${Number(slider.value) * 10}%`; };
      slider.onchange = () => void this.app.fileManager.processFrontMatter(file, frontmatter => { frontmatter.emotions = { ...(frontmatter.emotions ?? {}), [scale.id]: Number(slider.value) }; });
      const clear = row.createEl('button', { text: 'Сбросить', cls: 'ss-reset' });
      clear.onclick = () => void this.app.fileManager.processFrontMatter(file, frontmatter => { const emotions = { ...(frontmatter.emotions ?? {}) }; delete emotions[scale.id]; frontmatter.emotions = emotions; slider.value = '0'; output.setText('0'); fill.style.width = '0%'; });
    }
  }

  private drawTags(root: HTMLElement, file: TFile, fm: any, box: HTMLElement) {
    box.createEl('h3', { text: 'Мои теги' });
    const assigned = this.tags.normalize(fm.userTags);
    let refreshTagOptions = () => {};
    const list = box.createDiv({ cls: 'ss-chip-row ss-user-tag-list' });
    const addChip = (id: string) => {
      if (Array.from(list.querySelectorAll<HTMLElement>('[data-tag-id]')).some(chip => chip.dataset.tagId === id)) return;
      const tag = list.createEl('button', { cls: 'ss-chip ss-tag', attr: { type: 'button', 'data-tag-id': id, 'aria-label': `Удалить тег ${this.tags.label(id)}` } });
      tag.style.setProperty('--ss-tag-color', this.tags.color(id));
      tag.createSpan({ text: this.tags.label(id) });
      const remove = tag.createSpan({ text: '×', cls: 'ss-tag-remove' });
      tag.onclick = () => window.dispatchEvent(new CustomEvent('shikishelf-filter-tag', { detail: { id, kind: fm.kind==='book'?'book':fm.kind === 'manga' ? 'manga' : 'anime' } }));
      remove.onclick = event => {
        event.stopPropagation();
        void this.app.fileManager.processFrontMatter(file, frontmatter => frontmatter.userTags = this.tags.normalize(frontmatter.userTags).filter(value => value !== id));
        for (let index = assigned.indexOf(id); index >= 0; index = assigned.indexOf(id)) assigned.splice(index, 1);
        fm.userTags = this.tags.normalize(fm.userTags).filter((value: string) => value !== id);
        tag.remove();
        refreshTagOptions();
      };
    };
    assigned.forEach(addChip);
    const picker = list.createDiv({ cls: 'ss-tag-picker' });
    const plus = picker.createEl('button', { cls: 'ss-tag-add-button', text: '+', attr: { type: 'button', 'aria-label': 'Добавить тег', 'aria-expanded': 'false' } });
    const menu = picker.createDiv({ cls: 'ss-tag-menu' });
    const search = menu.createEl('input', { attr: { type: 'search', placeholder: 'Поиск тегов…', 'aria-label': 'Поиск по пользовательским тегам' } });
    const available = menu.createDiv({ cls: 'ss-tag-options' });
    const createRow = menu.createDiv({ cls: 'ss-tag-create' });
    const createInput = createRow.createEl('input', { attr: { type: 'text', placeholder: 'Новый тег', 'aria-label': 'Название нового тега' } });
    const createButton = createRow.createEl('button', { text: 'Создать' });
    const closeMenu = () => { picker.removeClass('is-open'); plus.setAttr('aria-expanded', 'false'); };
    const assign = (id: string) => {
      if (this.tags.normalize(fm.userTags).includes(id)) { closeMenu(); return; }
      void this.app.fileManager.processFrontMatter(file, frontmatter => frontmatter.userTags = Array.from(new Set([...this.tags.normalize(frontmatter.userTags), id])));
      fm.userTags = Array.from(new Set([...assigned, id])); assigned.push(id); addChip(id); closeMenu();
    };
    const drawOptions = () => {
      available.empty();
      const query = search.value.trim().toLocaleLowerCase();
      const candidates = this.tags.all().filter(tag => tag.name.toLocaleLowerCase().includes(query));
      candidates.forEach(tag => {
        const optionRow=available.createDiv({cls:'ss-tag-option-row'});
        const isAssigned=assigned.includes(tag.id);
        const option = optionRow.createEl('button', { cls: 'ss-tag-option', text: `${tag.name}${isAssigned?' ✓':''}`, attr: { type: 'button', ...(isAssigned?{disabled:'true'}:{}) } });
        option.style.setProperty('--ss-tag-color', tag.color); option.onclick = () => assign(tag.id);
        const included=tag.includeInEmotionGraph!==false;
        const graphToggle=optionRow.createEl('button',{cls:`ss-tag-graph-toggle${included?' is-enabled':''}`,attr:{type:'button','aria-label':`${included?'Выключить':'Включить'} участие тега ${tag.name} в эмо-графе`,title:included?'Участвует в эмо-графе':'Не участвует в эмо-графе'}});
        setIcon(graphToggle,'git-fork');
        graphToggle.style.setProperty('--ss-tag-color',tag.color);
        graphToggle.onclick=async event=>{event.stopPropagation();tag.includeInEmotionGraph=!included;await this.save();drawOptions();};
      });
      if (!candidates.length) available.createDiv({ cls: 'ss-tag-empty', text: 'Подходящих тегов нет. Создайте новый ниже.' });
    };
    refreshTagOptions = drawOptions;
    drawOptions(); search.oninput = drawOptions;
    plus.onclick = () => { const open = !picker.hasClass('is-open'); picker.toggleClass('is-open', open); plus.setAttr('aria-expanded', String(open)); if (open) search.focus(); };
    createButton.onclick = async () => {
      const tag = await this.tags.ensure(createInput.value);
      if (!tag) return;
      createInput.value = ''; assign(tag.id); drawOptions();
    };
    createInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); createButton.click(); } };
  }

  private drawInlineTagPicker(parent:HTMLElement,file:TFile,fm:any){
    const picker=parent.createDiv({cls:'ss-tag-picker ss-inline-tag-picker'});const plus=picker.createEl('button',{cls:'ss-tag-add-button',text:'+',attr:{type:'button','aria-label':'Добавить жанр из справочника','aria-expanded':'false'}});const menu=picker.createDiv({cls:'ss-tag-menu'});const search=menu.createEl('input',{attr:{type:'search',placeholder:'Поиск жанров…','aria-label':'Поиск жанров OML'}});const options=menu.createDiv({cls:'ss-tag-options'});let genres:Awaited<ReturnType<VaultRepository['genreCatalog']>>=[];const render=()=>{options.empty();const assigned=Array.isArray(fm.genre_ids)?fm.genre_ids as string[]:[];const labels=Array.isArray(fm.genres)?fm.genres as string[]:[];const query=search.value.trim().toLocaleLowerCase();const candidates=genres.filter(category=>`${category.name} ${category.aliases.join(' ')}`.toLocaleLowerCase().includes(query));for(const category of candidates){const isAssigned=assigned.includes(category.id);const button=options.createEl('button',{cls:'ss-category-option',text:`${category.name}${isAssigned?' ✓':''}`,attr:{type:'button',...(isAssigned?{disabled:'true'}:{})}});button.onclick=()=>{void this.app.fileManager.processFrontMatter(file,frontmatter=>{const ids=Array.isArray(frontmatter.genre_ids)?frontmatter.genre_ids as string[]:[];const names=Array.isArray(frontmatter.genres)?frontmatter.genres as string[]:[];frontmatter.genre_ids=Array.from(new Set([...ids,category.id]));frontmatter.genres=Array.from(new Set([...names,category.name]));});fm.genre_ids=Array.from(new Set([...assigned,category.id]));fm.genres=Array.from(new Set([...labels,category.name]));render()}}if(!candidates.length)options.createDiv({cls:'ss-tag-empty',text:'Жанры не найдены в справочнике OML.'})};void this.storage.genreCatalog().then(values=>{genres=values;render()});render();search.oninput=render;plus.onclick=()=>{const open=!picker.hasClass('is-open');picker.toggleClass('is-open',open);plus.setAttr('aria-expanded',String(open));if(open)search.focus()};
  }

  private drawNotes(root: HTMLElement, file: TFile, box: HTMLElement) {
    box.createEl('h3', { text: 'Личные заметки' });
    const area = box.createEl('textarea', { cls: 'ss-personal-notes', attr: { placeholder: 'Ваши мысли и впечатления…' } });
    void this.app.vault.read(file).then(text => { if (area.isConnected) area.value = readPersonalNotes(text); });
    let timer = 0;
    area.oninput = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        const content = await this.app.vault.read(file);
        await this.app.vault.modify(file, replacePersonalNotes(content, area.value));
      }, 400);
    };
  }

  private drawCharacters(root: HTMLElement, fm: any, box: HTMLElement) {
    box.createEl('h3', { text: 'Персонажи' });
    const chars = uniqueCharacters(Array.isArray(fm.characters) ? fm.characters : []).filter(isMainShikimoriCharacter);
    if (!chars.length) { box.createEl('p', { cls: 'ss-muted', text: 'Главные персонажи не указаны в данных Shikimori.' }); return; }
    const grid = box.createDiv({ cls: 'ss-character-grid' });
    chars.forEach(character => {
      const card = grid.createDiv({ cls: 'ss-character' });
      const title = character.russian || character.name || 'Персонаж';
      const url = normalizeShikimoriImageUrl(character.image?.original) || normalizeShikimoriImageUrl(character.image?.preview) || normalizeShikimoriImageUrl(character.image?.x96);
      if (url) {
        const img = card.createEl('img', { attr: { src: url, alt: title, loading: 'lazy' } });
        img.onerror = () => { img.remove(); this.characterFallback(card); };
      } else this.characterFallback(card);
      card.createEl('strong', { text: title, attr: { title } });
    });
  }

  private characterFallback(parent: HTMLElement) { parent.createDiv({ cls: 'ss-character-placeholder', text: 'Постер недоступен' }); }
}
