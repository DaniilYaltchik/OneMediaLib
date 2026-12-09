import { App, ItemView, MarkdownView, Modal, Notice, WorkspaceLeaf, setIcon } from 'obsidian';
import { MediaKind, ShelfEntry, ShelfSettings, ShikiItem, ShikimoriKind } from './types';
import { VaultRepository } from './vaultRepository';
import { ShikimoriService, normalizeShikimoriImageUrl } from './shikimoriService';
import { GoogleBookVolume, GoogleBooksService } from './googleBooksService';

export const VIEW_TYPE = 'shikishelf-library';
type ShelfRow = Awaited<ReturnType<VaultRepository['all']>>[number];

export class LibraryView extends ItemView {
  private kind: MediaKind | 'all' = 'anime';
  private query = '';
  private status = 'all';
  private year = 'all';
  private sort = 'title-asc';
  private genreSelect?: HTMLSelectElement;
  private studioSelect?: HTMLSelectElement;
  private tagSelect?: HTMLSelectElement;
  private rows: ShelfRow[] = [];
  private debounce?: number;
  private grid?: HTMLElement;
  private count?: HTMLElement;
  private yearSelect?: HTMLSelectElement;
  private statusSelect?: HTMLSelectElement;
  private activeFilters?: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private storage: VaultRepository, private api: ShikimoriService, private settings: () => ShelfSettings, private save: () => Promise<void>, private openGraph: () => void, private openScales: () => void) { super(leaf); }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Медиатека'; }
  getIcon() { return 'library'; }

  async onOpen() {
    this.kind = this.settings().lastKind;
    this.sort = this.settings().sort || 'title-asc';
    this.year = this.settings().year || 'all';
    this.registerEvent(this.app.metadataCache.on('changed', file => {
      if (file.path.startsWith(`${this.settings().libraryPath}/`)) void this.reloadRows();
    }));
    this.registerEvent(this.app.vault.on('rename', () => void this.reloadRows()));
    this.registerEvent(this.app.vault.on('delete', () => void this.reloadRows()));
    this.registerEvent(this.app.vault.on('create', file => {
      if (file.path.startsWith(`${this.settings().libraryPath}/`)) void this.reloadRows();
    }));
    await this.render();
  }

  async onClose() { if (this.debounce !== undefined) window.clearTimeout(this.debounce); }

  filterTag(tag: string, kind?: MediaKind) {
    this.query = '';
    if (kind) { this.kind = kind; this.settings().lastKind = kind; }
    this.settings().selectedTags = [tag];
    void this.save();
    void this.render();
  }

  filterGenre(genre: string, kind?: MediaKind) {
    this.query = '';
    if (kind) { this.kind = kind; this.settings().lastKind = kind; }
    this.settings().selectedGenres = [genre];
    this.settings().genreMatch = 'or';
    void this.save();
    void this.render();
  }

  private async reloadRows() {
    const all = await this.storage.all();
    const unique = new Map<string, ShelfRow>();
    for (const row of all) {
      const key = `${row.data.source}:${row.data.kind}:${row.data.id}`;
      if (!unique.has(key)) unique.set(key, row);
    }
    this.rows = [...unique.values()];
    this.renderCards();
  }

  private async render() {
    const root = this.contentEl;
    root.empty();
    root.addClass('shikishelf');
    const bar = root.createDiv({ cls: 'ss-toolbar' });
    const search = bar.createEl('input', { attr: { type: 'search', placeholder: 'Поиск по названию…', 'aria-label': 'Поиск по названиям' } });
    search.value = this.query;
    search.oninput = () => {
      this.query = search.value;
      if (this.debounce !== undefined) window.clearTimeout(this.debounce);
      this.debounce = window.setTimeout(() => this.renderCards(), 180);
    };

    const kind = bar.createEl('select', { cls: 'ss-control', attr: { 'aria-label': 'Тип произведения' } });
    [['all','Все произведения'],['anime', 'Аниме'], ['manga', 'Манга'], ['book', 'Книги']].forEach(([v, label]) => kind.createEl('option', { value: v, text: label }));
    kind.value = this.kind;
    kind.onchange = () => { this.kind = kind.value as MediaKind|'all'; if(this.kind!=='all')this.settings().lastKind = this.kind; void this.save(); this.renderCards(); };

    this.statusSelect = bar.createEl('select', { cls: 'ss-control', attr: { 'aria-label': 'Статус' } });
    this.statusSelect.onchange = () => { this.status = this.statusSelect!.value; this.renderCards(); };
    this.yearSelect = bar.createEl('select', { cls: 'ss-control', attr: { 'aria-label': 'Год выпуска' } });
    this.yearSelect.onchange = () => { this.year = this.yearSelect!.value; this.settings().year = this.year; void this.save(); this.renderCards(); };

    this.genreSelect = this.addMultiFilter(bar, 'Жанры', 'ss-genre-filter', this.settings().selectedGenres ?? [], selected => {
      this.settings().selectedGenres = selected; void this.save(); this.renderCards();
    });
    const genreMatch = bar.createEl('select', { cls: 'ss-control ss-genre-mode', attr: { 'aria-label': 'Логика жанров' } });
    [['or', 'Жанры: ИЛИ'], ['and', 'Жанры: И']].forEach(([v, label]) => genreMatch.createEl('option', { value: v, text: label }));
    genreMatch.value = this.settings().genreMatch ?? 'or';
    genreMatch.onchange = () => { this.settings().genreMatch = genreMatch.value as 'and' | 'or'; void this.save(); this.renderCards(); };
    this.studioSelect = this.addMultiFilter(bar, 'Студии', 'ss-studio-filter', this.settings().selectedStudios ?? [], selected => {
      this.settings().selectedStudios = selected; void this.save(); this.renderCards();
    });
    this.tagSelect = this.addMultiFilter(bar, 'Мои теги', 'ss-tag-filter', this.settings().selectedTags ?? [], selected => {
      this.settings().selectedTags = selected; void this.save(); this.renderCards();
    });

    const sort = bar.createEl('select', { cls: 'ss-control ss-sort', attr: { 'aria-label': 'Сортировка' } });
    [['title-asc', 'Название А–Я'], ['title-desc', 'Название Я–А'], ['year', 'Год: новые'], ['year-asc', 'Год: старые'], ['score', 'Рейтинг Shikimori'], ['personal', 'Моя оценка'], ['added', 'Недавно добавлены']].forEach(([v, label]) => sort.createEl('option', { value: v, text: label }));
    sort.value = this.sort;
    sort.onchange = () => { this.sort = sort.value; this.settings().sort = this.sort; void this.save(); this.renderCards(); };

    const reset = bar.createEl('button', { cls: 'ss-reset-filters', text: 'Сбросить' });
    reset.onclick = () => {
      this.query = ''; this.status = 'all'; this.year = 'all'; this.kind='all';
      this.settings().selectedGenres = []; this.settings().selectedStudios = []; this.settings().selectedTags = [];
      void this.save(); void this.render();
    };
    const button = (label: string, icon: string, fn: () => void) => { const b = bar.createEl('button', { text: label, cls: 'ss-action' }); setIcon(b, icon); b.onclick = fn; };
    button('Добавить', 'plus', () => new AddMediaModal(this.app, this.api, this.storage, this.settings().shikimoriUsername, username => { this.settings().shikimoriUsername = username; return this.save(); },()=>this.settings().googleBooksApiKey??'').open());
    button('Эмо-граф', 'scatter-chart', this.openGraph);
    button('Шкалы', 'sliders-horizontal', this.openScales);

    this.activeFilters = root.createDiv({ cls: 'ss-active-filters' });
    this.count = root.createDiv({ cls: 'ss-count' });
    this.grid = root.createDiv({ cls: 'ss-grid' });
    await this.reloadRows();
  }

  private addMultiFilter(parent: HTMLElement, label: string, className: string, selected: string[], onChange: (selected: string[]) => void): HTMLSelectElement {
    const wrap = parent.createDiv({ cls: `ss-multi-filter ${className}` });
    const trigger = wrap.createEl('button', { cls: 'ss-filter-trigger', attr: { type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
    const menu = wrap.createDiv({ cls: 'ss-filter-popover', attr: { role: 'group', 'aria-label': label } });
    const search = menu.createEl('input', { attr: { type: 'search', placeholder: `Найти: ${label.toLocaleLowerCase()}`, 'aria-label': `Поиск: ${label}` } });
    const options = menu.createDiv({ cls: 'ss-filter-options' });
    const hidden = document.createElement('select'); hidden.multiple = true; hidden.className = 'ss-hidden-select'; wrap.appendChild(hidden);
    const drawTrigger = () => {
      trigger.empty();
      const active = selected.length;
      trigger.createSpan({ text: label });
      if (active) trigger.createSpan({ cls: 'ss-filter-count', text: String(active) });
      trigger.createSpan({ cls: 'ss-filter-chevron', text: '⌄' });
      hidden.empty();
      selected.forEach(value => { const option = hidden.createEl('option', { value }); option.selected = true; });
    };
    const drawOptions = (values: string[], names = new Map<string, string>()) => {
      options.empty();
      if (!values.length) { options.createDiv({ cls: 'ss-filter-empty', text: `Нет доступных значений` }); return; }
      values.forEach(value => {
        const row = options.createEl('label', { cls: 'ss-filter-option' });
        const check = row.createEl('input', { attr: { type: 'checkbox', value } });
        check.checked = selected.includes(value);
        row.createSpan({ text: names.get(value) ?? value });
        check.onchange = () => {
          selected = check.checked ? [...new Set([...selected, value])] : selected.filter(x => x !== value);
          drawTrigger(); onChange(selected);
        };
      });
    };
    const values: string[] = [];
    drawTrigger(); drawOptions(values);
    search.oninput = () => Array.from(options.querySelectorAll('label')).forEach(el => {
      (el as HTMLElement).hidden = !el.textContent!.toLocaleLowerCase().includes(search.value.toLocaleLowerCase());
    });
    trigger.onclick = () => { const open = !wrap.hasClass('is-open'); wrap.toggleClass('is-open', open); trigger.setAttr('aria-expanded', String(open)); if (open) search.focus(); };
    wrap.addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Escape') { wrap.removeClass('is-open'); trigger.setAttr('aria-expanded', 'false'); trigger.focus(); } });
    wrap.addEventListener('change', e => { if ((e.target as HTMLElement).matches('input[type="checkbox"]')) { /* keeps the open popover stable for multi-select */ } });
    (hidden as any).__onChange = onChange;
    return hidden;
  }

  private updateMulti(select: HTMLSelectElement | undefined, values: string[], names = new Map<string, string>()) {
    if (!select) return;
    const wrap = select.parentElement!;
    const selected = new Set(Array.from(select.options).filter(o => o.selected).map(o => o.value));
    select.empty();
    values.forEach(value => { const option = select.createEl('option', { value, text: names.get(value) ?? value }); option.selected = selected.has(value); });
    const trigger = wrap.querySelector('.ss-filter-trigger') as HTMLButtonElement;
    const chosen = Array.from(select.options).filter(o => o.selected).map(o => o.value);
    trigger.empty(); trigger.createSpan({ text: wrap.classList.contains('ss-genre-filter') ? 'Жанры' : wrap.classList.contains('ss-studio-filter') ? (this.kind==='book'?'Издательства':'Студии') : 'Мои теги' });
    if (chosen.length) trigger.createSpan({ cls: 'ss-filter-count', text: String(chosen.length) });
    trigger.createSpan({ cls: 'ss-filter-chevron', text: '⌄' });
    const options = wrap.querySelector('.ss-filter-options')!; options.empty();
    const search = wrap.querySelector('input[type="search"]') as HTMLInputElement;
    if (!values.length) options.createDiv({ cls: 'ss-filter-empty', text: 'Нет доступных значений' });
    values.forEach(value => {
      const row = options.createEl('label', { cls: 'ss-filter-option' });
      const check = row.createEl('input', { attr: { type: 'checkbox', value } }); check.checked = chosen.includes(value); row.createSpan({ text: names.get(value) ?? value });
      row.hidden = !row.textContent!.toLocaleLowerCase().includes(search.value.toLocaleLowerCase());
      check.onchange = () => {
        const next = check.checked ? [...new Set([...chosen, value])] : chosen.filter(x => x !== value);
        Array.from(select.options).forEach(o => o.selected = next.includes(o.value));
        this.updateFilterCount(select); (select as any).__onChange?.(next);
      };
    });
    search.oninput = () => Array.from(options.querySelectorAll('label')).forEach(el => { (el as HTMLElement).hidden = !el.textContent!.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()); });
  }

  private updateFilterCount(select: HTMLSelectElement) {
    const wrap = select.parentElement!, trigger = wrap.querySelector('.ss-filter-trigger')!;
    const count = Array.from(select.options).filter(o => o.selected).length;
    const label = wrap.classList.contains('ss-genre-filter') ? 'Жанры' : wrap.classList.contains('ss-studio-filter') ? (this.kind==='book'?'Издательства':'Студии') : 'Мои теги';
    trigger.empty(); trigger.createSpan({ text: label }); if (count) trigger.createSpan({ cls: 'ss-filter-count', text: String(count) }); trigger.createSpan({ cls: 'ss-filter-chevron', text: '⌄' });
  }

  private renderCards() {
    const grid = this.grid, meta = this.count;
    if (!grid || !meta) return;
    grid.empty();
    const rows = this.rows.filter(x => this.kind==='all'||x.data.kind === this.kind);
    const years = [...new Set(rows.map(x => x.data.year).filter((y): y is number => !!y))].sort((a, b) => b - a);
    if (this.yearSelect) {
      this.yearSelect.empty(); this.yearSelect.createEl('option', { text: 'Все годы', value: 'all' });
      years.forEach(y => this.yearSelect!.createEl('option', { text: String(y), value: String(y) })); this.yearSelect.value = this.year;
      if (!this.yearSelect.value) { this.year = 'all'; this.settings().year = 'all'; void this.save(); }
    }
    const statuses = [...new Set(rows.map(x => x.data.localStatus).filter(Boolean))];
    const labels: Record<string, string> = { watching: 'Смотрю / читаю', completed: 'Завершено', planned: 'Запланировано', on_hold: 'Отложено', dropped: 'Брошено', rewatching: 'Пересматриваю', rereading: 'Перечитываю' };
    if (this.statusSelect) {
      this.statusSelect.empty(); this.statusSelect.createEl('option', { value: 'all', text: 'Все статусы' });
      statuses.forEach(s => this.statusSelect!.createEl('option', { value: s, text: labels[s] ?? s })); this.statusSelect.value = this.status;
      if (this.statusSelect.value !== this.status) this.status = 'all';
    }
    const genres = [...new Set(rows.flatMap(x => (x.data.genres ?? []).map(g => typeof g === 'string' ? g : g.name).filter(Boolean)))].sort((a, b) => a.localeCompare(b));
    const studios = [...new Set(rows.flatMap(x => (Array.isArray((x.data as any).studios) ? (x.data as any).studios.map((s: any) => typeof s === 'string' ? s : s.name) : String(x.data.studio ?? (x.data.kind==='book'?(x.data as any).publisher:'')).split(',').map(s => s.trim())).filter(Boolean)))].sort((a, b) => a.localeCompare(b));
    const tagIds = [...new Set(rows.flatMap(x => x.data.userTags ?? []))].sort();
    const tagNames = new Map((this.settings().tags ?? []).map(t => [t.id, t.name]));
    const validGenres = new Set(genres), validStudios = new Set(studios), validTags = new Set(tagIds);
    const keptGenres = (this.settings().selectedGenres ?? []).filter(x => validGenres.has(x));
    const keptStudios = (this.settings().selectedStudios ?? []).filter(x => validStudios.has(x));
    const keptTags = (this.settings().selectedTags ?? []).filter(x => validTags.has(x));
    if (keptGenres.length !== (this.settings().selectedGenres ?? []).length || keptStudios.length !== (this.settings().selectedStudios ?? []).length || keptTags.length !== (this.settings().selectedTags ?? []).length) {
      this.settings().selectedGenres = keptGenres; this.settings().selectedStudios = keptStudios; this.settings().selectedTags = keptTags; void this.save();
    }
    this.updateMulti(this.genreSelect, genres); this.updateMulti(this.studioSelect, studios); this.updateMulti(this.tagSelect, tagIds, tagNames);

    const query = this.query.trim().toLocaleLowerCase();
    const chosenGenres = this.settings().selectedGenres ?? [], chosenStudios = this.settings().selectedStudios ?? [], chosenTags = this.settings().selectedTags ?? [];
    const intersects = (filter: string[], own: string[]) => !filter.length || filter.some(v => own.includes(v));
    const visible = rows.filter(({ data }) => {
      const ownGenres = (data.genres ?? []).map(g => typeof g === 'string' ? g : g.name);
      const ownStudios = Array.isArray((data as any).studios) ? (data as any).studios.map((s: any) => typeof s === 'string' ? s : s.name) : String(data.studio ?? (data.kind==='book'?(data as any).publisher:'')).split(',').map(s => s.trim()).filter(Boolean);
      const ownTags = data.userTags ?? [];
      const names = `${data.name ?? ''} ${data.russian ?? ''} ${data.english ?? ''}`.toLocaleLowerCase();
      const genreMatch = !chosenGenres.length || (this.settings().genreMatch === 'and' ? chosenGenres.every(v => ownGenres.includes(v)) : chosenGenres.some(v => ownGenres.includes(v)));
      const authorNames=(data.authors??[]).map(author=>typeof author==='string'?author:author.russian||author.name).join(' ');
      const bookIds=`${(data as any).isbn10??''} ${(data as any).isbn13??''}`;
      const searchNames = `${names} ${authorNames} ${bookIds}`.toLocaleLowerCase();
      return genreMatch && intersects(chosenStudios, ownStudios) && chosenTags.every(tag => ownTags.includes(tag)) &&
        (this.status === 'all' || data.localStatus === this.status) && (this.year === 'all' || String(data.year ?? '') === this.year) && (!query || searchNames.includes(query));
    });
    this.renderActiveFilters(tagNames);
    visible.sort((a, b) => {
      switch (this.sort) {
        case 'title-desc': return (b.data.russian || b.data.name).localeCompare(a.data.russian || a.data.name, 'ru');
        case 'year': return (b.data.year ?? 0) - (a.data.year ?? 0);
        case 'year-asc': return (a.data.year ?? 0) - (b.data.year ?? 0);
        case 'score': return Number(b.data.score ?? 0) - Number(a.data.score ?? 0);
        case 'personal': return Number(b.data.personalRating ?? 0) - Number(a.data.personalRating ?? 0);
        case 'added': return b.file.stat.ctime - a.file.stat.ctime;
        default: return (a.data.russian || a.data.name).localeCompare(b.data.russian || b.data.name, 'ru');
      }
    });
    meta.setText(`${visible.length} ${visible.length === 1 ? 'произведение' : visible.length > 1 && visible.length < 5 ? 'произведения' : 'произведений'}`);
    if (!visible.length) { grid.createDiv({ cls: 'ss-empty', text: rows.length ? 'Ничего не найдено. Измените фильтры или поисковый запрос.' : this.kind==='book'?'В медиатеке пока нет книг. Добавьте книгу через Google Books.':'В медиатеке пока нет произведений. Добавьте тайтл через поиск Shikimori.' }); return; }
    for (const { file, data } of visible) {
      const title = data.russian || data.name || file.basename;
      const card = grid.createDiv({ cls: 'ss-card', attr: { role: 'button', tabindex: '0', 'aria-label': `${title}, ${data.year ?? 'год неизвестен'}` } });
      const poster = card.createDiv({ cls: 'ss-poster' });
      const imageUrl = normalizeShikimoriImageUrl((data as any).poster) ?? normalizeShikimoriImageUrl(data.image?.original) ?? normalizeShikimoriImageUrl(data.image?.preview);
      if (imageUrl) {
        const img = poster.createEl('img', { attr: { src: imageUrl, alt: title, loading: 'lazy' } });
        img.onerror = () => { img.remove(); if (!poster.querySelector('.ss-no-poster')) poster.createDiv({ cls: 'ss-no-poster', text: title }); };
      } else poster.createDiv({ cls: 'ss-no-poster', text: title });
      const info = card.createDiv({ cls: 'ss-card-info' });
      info.createEl('strong', { text: title, attr: { title } });
      const isBook=data.kind==='book';
      const authorText=(data.authors??[]).map(author=>typeof author==='string'?author:author.russian||author.name).filter(Boolean).join(', ');
      info.createDiv({ cls: 'ss-sub', text: isBook?`${data.year??'—'} · ${authorText||'Автор не указан'} · ${(data as any).publisher||'Издательство не указано'}`:`${data.year ?? '—'} · ★ ${data.score || '—'} · ${data.studio || 'Студия неизвестна'}` });
      const total = isBook?(data as any).pageCount:data.kind === 'anime' ? data.episodes : data.chapters;
      const progressLabel=isBook?'стр.':data.kind==='anime'?'эп.':'гл.';
      info.createDiv({ cls: 'ss-progress', text: `${statusText(data.localStatus)} · ${data.progress ?? 0}${total ? ` / ${total} ${progressLabel}` : ''}` });
      const open = async () => {
        let existing: WorkspaceLeaf | undefined;
        this.app.workspace.iterateAllLeaves(leaf => { if (!existing && leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) existing = leaf; });
        if (existing) { this.app.workspace.setActiveLeaf(existing, { focus: true }); await this.app.workspace.revealLeaf(existing); }
        else await this.app.workspace.getLeaf(false).openFile(file);
      };
      card.onclick = () => { void open(); }; card.onkeydown = e => { if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') { e.preventDefault(); void open(); } };
    }
  }

  private renderActiveFilters(tagNames: Map<string, string>) {
    if (!this.activeFilters) return;
    const host = this.activeFilters; host.empty();
    const entries: Array<{ label: string; remove: () => void }> = [];
    (this.settings().selectedGenres ?? []).forEach(value => entries.push({ label: value, remove: () => this.settings().selectedGenres = this.settings().selectedGenres.filter(x => x !== value) }));
    (this.settings().selectedStudios ?? []).forEach(value => entries.push({ label: value, remove: () => this.settings().selectedStudios = this.settings().selectedStudios.filter(x => x !== value) }));
    (this.settings().selectedTags ?? []).forEach(value => entries.push({ label: tagNames.get(value) ?? value, remove: () => this.settings().selectedTags = this.settings().selectedTags.filter(x => x !== value) }));
    if (this.status !== 'all') entries.push({ label: statusText(this.status), remove: () => { this.status = 'all'; } });
    if (this.year !== 'all') entries.push({ label: this.year, remove: () => { this.year = 'all'; } });
    entries.forEach(entry => {
      const chip = host.createEl('button', { cls: 'ss-active-filter', attr: { type: 'button', 'aria-label': `Убрать фильтр ${entry.label}` } });
      chip.createSpan({ text: entry.label }); chip.createSpan({ text: '×', cls: 'ss-active-filter-remove' });
      chip.onclick = () => { entry.remove(); void this.save(); this.renderCards(); };
    });
  }
}

function statusText(value: string) { return ({ planned: 'В планах', watching: 'Смотрю / читаю', completed: 'Завершено', on_hold: 'Отложено', dropped: 'Брошено', rewatching: 'Пересматриваю', rereading: 'Перечитываю' } as Record<string, string>)[value] ?? value; }

export class AddMediaModal extends Modal {
  private kind: MediaKind = 'anime'; private query = ''; private results: ShikiItem[] = []; private list: HTMLElement; private progressText: HTMLElement; private progressBar: HTMLProgressElement;
  private bookService:GoogleBooksService; private bookResults:GoogleBookVolume[]=[]; private bookDetails:HTMLElement; private selectedBook:ShelfEntry|null=null; private searchTimer?:number; private bookSearchRevision=0; private bookDetailRevision=0;
  constructor(app: App, private api: ShikimoriService, private storage: VaultRepository, private defaultUsername = '', private saveUsername: (username: string) => Promise<void> = async () => {},getGoogleBooksApiKey:()=>string=()=> '') { super(app);this.bookService=new GoogleBooksService(getGoogleBooksApiKey); }
  onOpen() {
    this.modalEl.addClass('ss-modal'); this.titleEl.setText('Добавить произведение');
    const row = this.contentEl.createDiv({ cls: 'ss-search-row' }); const type = row.createEl('select');
    [['anime', 'Аниме'], ['manga', 'Манга'],['book','Книги']].forEach(([v, label]) => type.createEl('option', { value: v, text: label }));
    const input = row.createEl('input', { attr: { type: 'search', placeholder: 'Название…' } });
    const run = () => { this.query = input.value;if(this.searchTimer!==undefined)window.clearTimeout(this.searchTimer);void this.search(); }; input.onkeydown = e => { if (e.key === 'Enter') run(); };
    input.oninput=()=>{if(this.kind!=='book')return;this.query=input.value;if(this.searchTimer!==undefined)window.clearTimeout(this.searchTimer);this.searchTimer=window.setTimeout(()=>void this.search(),700);};
    const button = row.createEl('button', { text: 'Найти' }); button.onclick = run; this.list = this.contentEl.createDiv({ cls: 'ss-results' });
    this.bookDetails=this.contentEl.createDiv({cls:'ss-book-selected'});
    const importSection=this.contentEl.createDiv({cls:'ss-shikimori-import'});
    importSection.createEl('hr'); importSection.createEl('h3', { text: 'Импорт списка Shikimori' });
    importSection.createEl('p', { text: 'Публичный список можно импортировать по имени пользователя. Секреты аккаунта плагин не запрашивает.' });
    const user = importSection.createEl('input', { attr: { placeholder: 'Имя пользователя Shikimori', value: this.defaultUsername } });
    const progress = importSection.createDiv({ cls: 'ss-import-progress', attr: { 'aria-live': 'polite' } });
    this.progressText = progress.createDiv({ cls: 'ss-import-progress-label', text: 'Импорт ещё не запущен.' });
    this.progressBar = progress.createEl('progress', { attr: { max: '100', value: '0', 'aria-label': 'Прогресс импорта' } });
    for (const kind of ['anime', 'manga'] as ShikimoriKind[]) {
      const imp = this.contentEl.createEl('button', { text: `Импортировать ${kind}-список` });
      imp.onclick = () => void this.importUserList(kind, user.value, imp);
      importSection.appendChild(imp);
    }
    type.onchange = () => { if(this.searchTimer!==undefined)window.clearTimeout(this.searchTimer);this.bookSearchRevision++;this.bookDetailRevision++;this.kind = type.value as MediaKind;this.list.empty();this.bookDetails.empty();this.selectedBook=null;input.placeholder=this.kind==='book'?'Название книги или автор…':'Название…';importSection.toggleClass('is-book-hidden',this.kind==='book');if(this.kind==='book')void this.search(); };
    importSection.toggleClass('is-book-hidden',false);
  }
  async onClose(){if(this.searchTimer!==undefined)window.clearTimeout(this.searchTimer);this.bookSearchRevision++;this.bookDetailRevision++;}
  private async importUserList(kind: ShikimoriKind, rawUsername: string, button: HTMLButtonElement) {
    const username = rawUsername.trim();
    if (!username) { new Notice('Введите ник Shikimori.'); return; }
    const buttons = Array.from(this.contentEl.querySelectorAll('button')) as HTMLButtonElement[];
    buttons.forEach(item => item.disabled = true);
    const setProgress = (stage: string, done?: number, total?: number) => {
      if (total === undefined) { this.progressBar.removeAttribute('value'); this.progressText.setText(stage); return; }
      const percent = total > 0 ? Math.floor(done! * 100 / total) : 100;
      this.progressBar.value = percent;
      this.progressText.setText(`${stage}: ${done}/${total} (${percent}%)`);
    };
    let imported = 0, updated = 0, skipped = 0, failed = 0, incomplete = 0;
    try {
      await this.saveUsername(username);
      setProgress('Получаю профиль Shikimori');
      const profile = await this.api.profile(username);
      if (!profile?.id) throw new Error('В ответе профиля Shikimori отсутствует ID пользователя.');
      setProgress('Загружаю список произведений');
      const rates = await this.api.userList(kind, profile.id);
      const items = rates.map(rate => ({ rate, entity: rate?.[kind] ?? rate?.target })).filter(row => row.entity);
      const existingById = new Map((await this.storage.all()).filter(row => row.data.kind === kind).map(row => [String(row.data.id), row]));
      const total = items.length;
      this.progressBar.max = 100; this.progressBar.value = 0;
      if (!total) { setProgress('В списке нет произведений', 0, 0); new Notice('Список Shikimori пуст.'); return; }
      let done = 0;
      for (const { rate, entity } of items) {
        try {
          const id = Number(entity.id), key = String(id), existing = existingById.get(key);
          const remoteRate = importedRate(kind, rate);
          const rateChanged = !existing || !sameImportedRate(existing.data, remoteRate, kind);
          const summaryChanged = !existing || summaryDiffers(existing.data, entity);
          const detailsNeeded = !existing || existing.data.shikimoriDetailsVersion !== 1 || summaryChanged;
          const title = entity.russian || entity.name || id;
          if (existing && !rateChanged && !detailsNeeded) {
            skipped++;
            setProgress(`Без изменений · ${title}`, done + 1, total);
          } else if (existing && !detailsNeeded) {
            await this.storage.updateProfileRate(existing.file, remoteRate);
            Object.assign(existing.data, remoteRate);
            updated++;
            setProgress(`Обновлен профиль Shikimori · ${title}`, done + 1, total);
          } else {
            setProgress(`Получаю изменения · ${title}`, done, total);
            let full: ShikiItem, detailsSucceeded = true;
            try { full = await this.api.details(kind, id); }
            catch (error) {
              detailsSucceeded = false;
              failed++;
              console.warn('OneMediaLib: подробные данные не получены; сохранены только данные профиля', id, error);
              full = existing ? existing.data : { ...entity, id, kind, shikimoriDetailsVersion: 0 };
            }
            if (existing && !detailsSucceeded) {
              await this.storage.updateProfileRate(existing.file, remoteRate, true);
              Object.assign(existing.data, remoteRate, { shikimoriDetailsVersion: 0 });
              if (rateChanged) updated++;
            } else {
              const entry = defaultEntry(full, rate);
              if (!detailsSucceeded) entry.shikimoriDetailsVersion = 0;
              const file = await this.storage.upsert(entry, { syncProfileRate: true });
              if (entry.shikimoriDetailsVersion !== 1) incomplete++;
              if (existing) updated++; else imported++;
              existingById.set(key, { file, data: entry });
            }
            setProgress(`Сохранено · ${title}`, done + 1, total);
          }
        } catch (error) {
          failed++;
          console.error('OneMediaLib: не удалось импортировать запись', entity?.id, error);
        }
        done++;
        setProgress('Обработка медиатеки', done, total);
        await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      }
      const duplicates = await this.storage.findDuplicateGroups();
      const summary = `Импорт завершён: добавлено ${imported}, обновлено ${updated}, без изменений ${skipped}. Ошибок: ${failed}${incomplete ? `; неполные подробности: ${incomplete}` : ''}.`;
      this.progressText.setText(summary);
      new Notice(`${summary}${duplicates.length ? ` Найдено групп дубликатов: ${duplicates.length}; файлы сохранены.` : ''}`, 10000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.progressBar.removeAttribute('value'); this.progressText.setText(`Импорт остановлен: ${message}`);
      new Notice(message, 10000);
    } finally { buttons.forEach(item => item.disabled = false); button.disabled = false; }
  }
  private async search() {
    if (!this.query.trim()) return; this.list.empty(); this.list.setText('Поиск…');
    try {
      if(this.kind==='book'){await this.searchBooks();return;}
      this.results = await this.api.search(this.kind, this.query); this.list.empty();
      for (const item of this.results) {
        const row = this.list.createDiv({ cls: 'ss-result' });
        const image = normalizeShikimoriImageUrl(item.image?.preview) ?? normalizeShikimoriImageUrl(item.image?.original);
        if (image) { const img = row.createEl('img', { attr: { src: image, loading: 'lazy', alt: item.russian || item.name } }); img.onerror = () => img.remove(); }
        const text = row.createDiv(); text.createEl('strong', { text: item.russian || item.name }); text.createDiv({ text: `${item.aired_on?.slice(0, 4) || item.released_on?.slice(0, 4) || '—'} · ★ ${item.score || '—'}` });
        const add = row.createEl('button', { text: 'Добавить' });
        add.onclick = async () => { try { const full = await this.api.details(item.kind, item.id); const file = await this.storage.upsert(defaultEntry(full)); await this.app.workspace.getLeaf(false).openFile(file); new Notice('Добавлено в медиатеку'); this.close(); } catch (e) { new Notice(String(e)); } };
      }
    } catch (e) { this.list.setText(String(e)); }
  }

  private async searchBooks(){
    const revision=++this.bookSearchRevision;
    this.list.empty();this.bookDetails.empty();this.selectedBook=null;
    try{
      const results=await this.bookService.search(this.query);if(revision!==this.bookSearchRevision||this.kind!=='book')return;this.bookResults=results;this.list.empty();
      if(!this.bookResults.length){this.list.setText('Книги не найдены. Попробуйте изменить запрос.');return;}
      for(const volume of this.bookResults){
        const row=this.list.createDiv({cls:'ss-result'});
        if(volume.cover){const image=row.createEl('img',{attr:{src:volume.cover,alt:volume.title,loading:'lazy'}});image.onerror=()=>image.remove();}
        const text=row.createDiv();text.createEl('strong',{text:volume.title});
        text.createDiv({text:`${volume.authors.join(', ')||'Автор не указан'} · ${volume.publishedDate?.slice(0,4)||'Год не указан'}`});
        row.createEl('button',{text:'Выбрать'}).onclick=()=>void this.selectBook(volume.id);
      }
    }catch(error){if(revision===this.bookSearchRevision&&this.kind==='book')this.list.setText(error instanceof Error?error.message:String(error));}
  }

  private async selectBook(volumeId:string){
    const revision=++this.bookDetailRevision;
    this.bookDetails.empty();this.bookDetails.setText('Загружаю сведения…');
    try{
      const volume=await this.bookService.details(volumeId);if(revision!==this.bookDetailRevision||this.kind!=='book')return;const entry=this.bookService.toShelfEntry(volume);this.selectedBook=entry;this.bookDetails.empty();
      if(entry.poster){const image=this.bookDetails.createEl('img',{cls:'ss-book-picked-poster',attr:{src:entry.poster,alt:entry.name,loading:'lazy'}});image.onerror=()=>image.remove();}
      this.bookDetails.createEl('h3',{text:entry.name});
      const metadata=[
        entry.authors?.length?`Авторы: ${(entry.authors as string[]).join(', ')}`:'',
        entry.publisher?`Издательство: ${entry.publisher}`:'',entry.publishedDate?`Дата публикации: ${entry.publishedDate}`:'',
        entry.isbn10?`ISBN-10: ${entry.isbn10}`:'',entry.isbn13?`ISBN-13: ${entry.isbn13}`:'',
        entry.pageCount?`Страниц: ${entry.pageCount}`:'',entry.language?`Язык: ${entry.language}`:'',entry.genres?.length?`Категории: ${entry.genres.join(', ')}`:''
      ].filter(Boolean);
      if(entry.description)this.bookDetails.createDiv({cls:'ss-book-description',text:entry.description.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,700)});
      metadata.forEach(line=>this.bookDetails.createDiv({cls:'ss-muted',text:line}));
      this.bookDetails.createEl('button',{text:'Добавить книгу',attr:{type:'button'}}).onclick=async()=>{
        const exact=(await this.storage.all()).some(row=>row.data.kind==='book'&&row.data.source==='google_books'&&String(row.data.googleVolumeId??row.data.id)===String(entry.googleVolumeId??entry.id));
        const possible=await this.storage.findPotentialBookDuplicates(entry);
        if(possible.length)new Notice(`Возможный дубликат по ISBN: ${possible.map(item=>item.data.name).slice(0,3).join(', ')}. Будет добавлено отдельное издание.`,9000);
        const file=await this.storage.upsert(entry);await this.app.workspace.getLeaf(false).openFile(file);new Notice(exact?'Карточка издания обновлена.':'Книга добавлена в медиатеку.');this.close();
      };
    }catch(error){if(revision===this.bookDetailRevision)this.bookDetails.setText(error instanceof Error?error.message:String(error));}
  }
}

function importedRate(kind:MediaKind,rate:any):Pick<ShelfEntry,'localStatus'|'progress'|'volumeProgress'|'personalRating'>{return{localStatus:rate?.status??'planned',progress:Number(kind==='anime'?rate?.episodes:rate?.chapters)||0,volumeProgress:kind==='manga'&&rate?.volumes!=null?Number(rate.volumes):null,personalRating:Number(rate?.score)>0?Math.min(10,Number(rate.score)):null};}
function sameImportedRate(existing:ShelfEntry,incoming:Pick<ShelfEntry,'localStatus'|'progress'|'volumeProgress'|'personalRating'>,kind:MediaKind):boolean{return(existing.localStatus??'planned')===incoming.localStatus&&Number(existing.progress??0)===incoming.progress&&(kind!=='manga'||(existing.volumeProgress==null?null:Number(existing.volumeProgress))===incoming.volumeProgress)&&(existing.personalRating==null?null:Number(existing.personalRating))===incoming.personalRating;}
function summaryDiffers(existing:ShelfEntry,entity:any):boolean{const textFields:Array<[string,unknown]>=[['name',entity?.name],['russian',entity?.russian]];for(const[key,value]of textFields)if(value!=null&&String(existing[key as keyof ShelfEntry]??'')!==String(value))return true;if(entity?.score!=null&&Number(existing.score)!==Number(entity.score))return true;const date=entity?.aired_on??entity?.released_on;if(date){const year=Number(String(date).slice(0,4));if(year&&Number(existing.year)!==year)return true;}for(const key of ['episodes','chapters','volumes']as const)if(entity?.[key]!=null&&Number(existing[key]??0)!==Number(entity[key]))return true;const image=normalizeShikimoriImageUrl(entity?.image?.original);const poster=normalizeShikimoriImageUrl((existing as any).poster??existing.image?.original);return Boolean(image&&image!==poster);}
function defaultEntry(item: ShikiItem, rate?: any): ShelfEntry { return { ...item, source: 'shikimori', ...importedRate(item.kind, rate), userTags: [], emotions: {}, year: Number((item.aired_on || item.released_on || '').slice(0, 4)) || undefined }; }
