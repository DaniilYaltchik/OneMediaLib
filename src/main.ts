import { MarkdownPostProcessorContext, MarkdownView, Notice, Platform, Plugin, PluginSettingTab, Setting, WorkspaceLeaf } from 'obsidian';
import { CardSection, DEFAULT_SETTINGS, ensureBuiltinEmotionScales, MediaKind, ShelfSettings } from './types';
import { VaultRepository } from './vaultRepository';
import { ShikimoriService } from './shikimoriService';
import { AddMediaModal, LibraryView, VIEW_TYPE } from './libraryView';
import { TitleRenderer } from './titleRenderer';
import { EmotionScaleManager } from './emotionScaleManager';
import { createInfluenceControl, EmotionGraphDetailsView, EmotionGraphView, GRAPH_DETAILS_VIEW_TYPE, GRAPH_VIEW_TYPE } from './emotionGraphView';
import { FrontmatterVisibility } from './frontmatterVisibility';
import { CategoryRegistry } from './categoryRegistry';
import { CategoryManagerModal } from './categoryManager';

export default class OneMediaLibPlugin extends Plugin {
  settings: ShelfSettings;
  private storage: VaultRepository;
  private api: ShikimoriService;
  private frontmatterVisibility: FrontmatterVisibility;
  private registrySnapshot='';
  private categoryRegistry:CategoryRegistry;
  async onload() {
    await this.loadSettings();
    this.frontmatterVisibility=new FrontmatterVisibility(this.app,()=>this.settings.showYaml);
    // The source-editor extension is optional on mobile. Use both Obsidian's flag
    // and browser signals because embedded Android WebViews may report the flag late.
    const mobileRuntime = Platform.isMobile || document.body.classList.contains('is-mobile') || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!mobileRuntime) this.registerEditorExtension(this.frontmatterVisibility.extension());
    this.app.workspace.onLayoutReady(()=>this.frontmatterVisibility.refresh());
    this.registerEvent(this.app.workspace.on('file-open',()=>this.frontmatterVisibility.refresh()));
    this.registerEvent(this.app.metadataCache.on('changed',file=>{if(this.app.workspace.getActiveFile()?.path===file.path)this.frontmatterVisibility.refresh();}));
    this.registerEvent(this.app.metadataCache.on('changed',file=>{if(file.path===this.storage.registryPath())void this.reloadRegistry();}));
    this.addCommand({id:'toggle-current-yaml',name:'Показать/скрыть YAML текущей карточки',callback:()=>this.frontmatterVisibility.toggleCurrent()});
    this.api=new ShikimoriService(()=>this.settings.userAgent);
    this.registerView(VIEW_TYPE,(leaf:WorkspaceLeaf)=>new LibraryView(leaf,this.storage,this.api,()=>this.settings,()=>this.saveSettings(),()=>void this.activateGraph(),()=>new EmotionScaleManager(this.app,()=>this.settings,()=>this.saveSettings(),()=>this.refreshNotePreviews()).open()));
    this.registerView(GRAPH_VIEW_TYPE,(leaf:WorkspaceLeaf)=>new EmotionGraphView(leaf,this.storage,()=>this.settings,()=>this.saveSettings()));
    this.registerView(GRAPH_DETAILS_VIEW_TYPE,(leaf:WorkspaceLeaf)=>new EmotionGraphDetailsView(leaf));
    this.app.workspace.onLayoutReady(()=>{this.removeSidebarLibraryLeaves();void this.reportDuplicates();void this.storage.migrateCategoryProperties().catch(error=>new Notice(`Миграция категорий отменена, резервная копия сохранена: ${String(error)}`));});
    this.addRibbonIcon('library','Открыть медиатеку',()=>void this.activateView());
    this.addCommand({id:'open-library',name:'Открыть медиатеку',callback:()=>void this.activateView()});
    this.addCommand({id:'open-emotion-graph',name:'Открыть эмо-граф',callback:()=>void this.activateGraph()});
    window.addEventListener('shikishelf-filter-tag',this.onFilterTag as EventListener);
    window.addEventListener('shikishelf-filter-genre',this.onFilterGenre as EventListener);
    this.addCommand({id:'add-title',name:'Добавить произведение Shikimori',callback:()=>this.openAddMediaModal()});
    const renderer=new TitleRenderer(this.app,this.storage,this.api,()=>this.settings,()=>this.saveSettings(),(kind,id)=>void this.activateSimilar(kind,id));
    this.registerMarkdownCodeBlockProcessor('shikishelf-card',async(source,el,ctx:MarkdownPostProcessorContext)=>{
      // The card block itself identifies this note, even while metadataCache is still indexing YAML.
      this.frontmatterVisibility.markNote(ctx.sourcePath);
      const root=el.closest<HTMLElement>('.markdown-reading-view, .markdown-preview-view');
      root?.addClass('ss-shikishelf-note');
      root?.classList.toggle('ss-yaml-visible',this.frontmatterVisibility.isRevealed(ctx.sourcePath));
      await renderer.render(el,source,ctx.sourcePath);
      this.frontmatterVisibility.markNote(ctx.sourcePath);
    });
    this.registerMarkdownPostProcessor((el,ctx)=>{const detail=el.querySelector('.ss-detail');if(detail){const root=el.closest('.markdown-reading-view')??el.closest('.markdown-preview-view');root?.addClass('ss-shikishelf-note');root?.classList.toggle('ss-yaml-visible',this.frontmatterVisibility.isRevealed(ctx.sourcePath));}});
    this.addSettingTab(new ShelfSettingTab(this.app,this));
  }
  async onunload(){window.removeEventListener('shikishelf-filter-tag',this.onFilterTag as EventListener);window.removeEventListener('shikishelf-filter-genre',this.onFilterGenre as EventListener);this.app.workspace.detachLeavesOfType(VIEW_TYPE);this.app.workspace.detachLeavesOfType(GRAPH_VIEW_TYPE);this.app.workspace.detachLeavesOfType(GRAPH_DETAILS_VIEW_TYPE);}
  private onFilterTag=(event:CustomEvent<{id:string;kind:MediaKind}>)=>void this.activateView(event.detail?.id,event.detail?.kind);
  private onFilterGenre=(event:CustomEvent<{genre:string;kind:MediaKind}>)=>void this.activateView(undefined,event.detail?.kind,event.detail?.genre);
  private removeSidebarLibraryLeaves(){
    const leaves=this.app.workspace.getLeavesOfType(VIEW_TYPE);
    const central=leaves.filter(leaf=>leaf.getRoot()===this.app.workspace.rootSplit);
    const keep=central[0];
    for(const leaf of leaves)if(leaf!==keep)leaf.detach();
  }
  private async reportDuplicates(){
    const groups=await this.storage.findDuplicateGroups();
    if(!groups.length)return;
    console.warn('OneMediaLib: existing duplicate records (left untouched)',groups);
    const summary=groups.slice(0,4).map(group=>`${group.title}: ${group.files.join(', ')}`).join(' · ');
    new Notice(`Найдены дубликаты Shikimori (${groups.length} групп). Файлы не удалялись. ${summary}${groups.length>4?' Полный список — в консоли разработчика.':''}`,12000);
  }
  private openAddMediaModal(){
    new AddMediaModal(this.app,this.api,this.storage,this.settings.shikimoriUsername,async username=>{this.settings.shikimoriUsername=username;await this.saveSettings();},()=>this.settings.googleBooksApiKey??'').open();
  }
  async loadSettings(){const stored=(await this.loadData())??{};this.settings=Object.assign({},DEFAULT_SETTINGS,stored);this.storage=new VaultRepository(this.app,()=>this.settings.libraryPath);await this.storage.ensureFolders();this.categoryRegistry=new CategoryRegistry(this.app,()=>this.settings.libraryPath);await this.categoryRegistry.ensure();this.storage.setCategoryRegistry(this.categoryRegistry);const registry=await this.storage.readRegistry();if(registry){this.settings.tags=registry.tags;this.settings.scales=ensureBuiltinEmotionScales(registry.scales);await this.storage.writeRegistry({tags:this.settings.tags,scales:this.settings.scales});}else{const initial={tags:Array.isArray(stored.tags)?stored.tags:[],scales:ensureBuiltinEmotionScales(Array.isArray(stored.scales)?stored.scales:[])};this.settings.tags=initial.tags;this.settings.scales=initial.scales;await this.storage.writeRegistry(initial);const {tags:_tags,scales:_scales,...preferences}=stored;await this.saveData(preferences);}this.registrySnapshot=JSON.stringify({tags:this.settings.tags,scales:this.settings.scales});}
  async saveSettings(){this.settings.scales=ensureBuiltinEmotionScales(this.settings.scales??[]);const registry={tags:this.settings.tags??[],scales:this.settings.scales};const snapshot=JSON.stringify(registry);if(snapshot!==this.registrySnapshot){await this.storage.writeRegistry(registry);this.registrySnapshot=snapshot;}const {tags:_tags,scales:_scales,...preferences}=this.settings;await this.saveData(preferences);this.refreshGraphViews();}
  private async reloadRegistry(){const registry=await this.storage.readRegistry();if(!registry)return;this.settings.tags=registry.tags;this.settings.scales=ensureBuiltinEmotionScales(registry.scales);await this.storage.writeRegistry({tags:this.settings.tags,scales:this.settings.scales});this.registrySnapshot=JSON.stringify({tags:this.settings.tags,scales:this.settings.scales});const {tags:_tags,scales:_scales,...preferences}=this.settings;await this.saveData(preferences);this.refreshNotePreviews();}
  refreshNotePreviews(){this.frontmatterVisibility.refresh();this.app.workspace.iterateAllLeaves(leaf=>{if(leaf.view instanceof MarkdownView)leaf.view.previewMode.rerender(true);});this.refreshGraphViews();}
  private refreshGraphViews(){this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE).forEach(leaf=>(leaf.view as EmotionGraphView).refresh());}
  async activateView(tag?:string,kind?:MediaKind,genre?:string){
    const views=this.app.workspace.getLeavesOfType(VIEW_TYPE);
    let leaf=views.find(candidate=>candidate.getRoot()===this.app.workspace.rootSplit);
    for(const old of views)if(old!==leaf)old.detach();
    if(!leaf)leaf=this.app.workspace.getLeaf(true);
    await leaf.setViewState({type:VIEW_TYPE,active:true});
    this.app.workspace.revealLeaf(leaf);
    if(tag)(leaf.view as LibraryView).filterTag(tag,kind);
    else if(genre)(leaf.view as LibraryView).filterGenre(genre,kind);
  }
  async activateGraph(){let leaf=this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE)[0];if(!leaf)leaf=this.app.workspace.getLeaf('tab');await leaf.setViewState({type:GRAPH_VIEW_TYPE,active:true});this.app.workspace.revealLeaf(leaf);}
  async activateSimilar(kind:MediaKind,id:number|string){await this.activateGraph();const leaf=this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE)[0];if(leaf)(leaf.view as EmotionGraphView).showSimilarFor(kind,id);}
}
class ShelfSettingTab extends PluginSettingTab {
  constructor(app:PluginSettingTab['app'],private plugin:OneMediaLibPlugin){super(app,plugin);}
  display(){const {containerEl}=this;containerEl.empty();containerEl.createEl('h2',{text:'OneMediaLib'});
    new Setting(containerEl).setName('Папка медиатеки').setDesc('Markdown-карточки хранятся внутри этой папки хранилища.').addText(t=>t.setValue(this.plugin.settings.libraryPath).onChange(async v=>{this.plugin.settings.libraryPath=v.trim().replace(/\/$/,'')||'Медиатека';await this.plugin.saveSettings();await this.plugin['storage'].ensureFolders();}));
    new Setting(containerEl).setName('Имя пользователя Shikimori').setDesc('Используется для импорта публичного списка, пароль не нужен.').addText(t=>t.setValue(this.plugin.settings.shikimoriUsername).onChange(async v=>{this.plugin.settings.shikimoriUsername=v.trim();await this.plugin.saveSettings();}));
    new Setting(containerEl).setName('User-Agent').setDesc('Имя плагина в запросах к API Shikimori.').addText(t=>t.setValue(this.plugin.settings.userAgent).onChange(async v=>{this.plugin.settings.userAgent=v.trim()||DEFAULT_SETTINGS.userAgent;await this.plugin.saveSettings();}));
    new Setting(containerEl).setName('Google Books API key (необязательно)').setDesc('Используется для отдельной квоты Google Books. OAuth и вход в аккаунт не нужны. Ограничьте ключ API Google Books в Google Cloud и храните его только в настройках плагина.').addText(t=>{t.inputEl.type='password';t.inputEl.autocomplete='off';t.setPlaceholder('Вставьте API key').setValue(this.plugin.settings.googleBooksApiKey??'').onChange(async value=>{this.plugin.settings.googleBooksApiKey=value.trim();await this.plugin.saveSettings();});});
    containerEl.createEl('h3',{text:'Секции карточки'});
    const labels:Record<Exclude<CardSection,'progress'>,string>={info:'Основная информация',emotions:'Эмоциональный профиль',tags:'Мои теги',characters:'Персонажи',notes:'Личные заметки'};
    (Object.keys(labels) as Array<keyof typeof labels>).forEach(key=>new Setting(containerEl).setName(labels[key]).addToggle(t=>t.setValue(this.plugin.settings.cardSections?.[key]??true).onChange(async v=>{this.plugin.settings.cardSections={...DEFAULT_SETTINGS.cardSections,...this.plugin.settings.cardSections,[key]:v};await this.plugin.saveSettings();this.plugin.refreshNotePreviews();})));
    new Setting(containerEl).setName('Показывать YAML').setDesc('Отображать Frontmatter у карточек OneMediaLib во всех режимах.').addToggle(t=>t.setValue(this.plugin.settings.showYaml).onChange(async v=>{this.plugin.settings.showYaml=v;await this.plugin.saveSettings();this.plugin.refreshNotePreviews();}));
    containerEl.createEl('h3',{text:'Эмо-граф'});
    createInfluenceControl(containerEl,this.plugin.settings,()=>void this.plugin.saveSettings());
    const thresholdRow=containerEl.createDiv({cls:'ss-graph-threshold-setting'});
    thresholdRow.createEl('label',{text:'Порог автоматической связи'});
    const threshold=thresholdRow.createEl('input',{attr:{type:'range',min:'0',max:'100',step:'1','aria-label':'Порог автоматической связи'}});
    const thresholdNumber=thresholdRow.createEl('input',{attr:{type:'number',min:'0',max:'100',step:'1','aria-label':'Порог в процентах'}});
    const thresholdValue=()=>Math.round(Math.max(0,Math.min(1,Number(this.plugin.settings.similarityThreshold??0.75)))*100);
    const updateThreshold=()=>{threshold.value=String(thresholdValue());thresholdNumber.value=String(thresholdValue());};
    const commitThreshold=async(value:string)=>{const parsed=Number(value);if(!Number.isFinite(parsed))return;this.plugin.settings.similarityThreshold=Math.max(0,Math.min(100,parsed))/100;updateThreshold();await this.plugin.saveSettings();};
    threshold.oninput=()=>{thresholdNumber.value=threshold.value;this.plugin.settings.similarityThreshold=Number(threshold.value)/100;};
    threshold.onchange=()=>void commitThreshold(threshold.value);
    thresholdNumber.onchange=()=>void commitThreshold(thresholdNumber.value);
    updateThreshold();
    containerEl.createEl('h3',{text:'Пользовательские теги'});
    for(const tag of this.plugin.settings.tags??[]){const row=containerEl.createDiv({cls:'ss-tag-setting'});const name=row.createEl('input',{attr:{value:tag.name,'aria-label':'Название тега'}});const color=row.createEl('input',{attr:{type:'color',value:tag.color,'aria-label':'Цвет тега'}});name.onchange=async()=>{tag.name=name.value.trim()||tag.name;await this.plugin.saveSettings();this.plugin.refreshNotePreviews();};color.onchange=async()=>{tag.color=color.value;await this.plugin.saveSettings();this.plugin.refreshNotePreviews();};}
    const addTag=containerEl.createEl('button',{text:'Добавить тег'});addTag.onclick=async()=>{this.plugin.settings.tags=[...(this.plugin.settings.tags??[]),{id:crypto.randomUUID(),name:'Новый тег',color:'#8b7bea'}];await this.plugin.saveSettings();this.display();};
    const importBtn=containerEl.createEl('button',{text:'Открыть поиск и импорт'});importBtn.onclick=()=>this.plugin['openAddMediaModal']();
    new Setting(containerEl).setName('Единый справочник').setDesc('Жанры, тематики, демография и категории источников.').addButton(button=>button.setButtonText('Управление категориями').onClick(()=>new CategoryManagerModal(this.app,this.plugin['categoryRegistry'],this.plugin['storage']).open()));
    const scales=containerEl.createEl('button',{text:'Управление эмоциональными шкалами'});scales.onclick=()=>new EmotionScaleManager(this.app,()=>this.plugin.settings,()=>this.plugin.saveSettings(),()=>this.plugin.refreshNotePreviews()).open();
    containerEl.createEl('p',{text:'OAuth-подключение не включено: официальный обмен токена требует client_secret, который небезопасно хранить в мобильном клиенте. Публичный поиск и импорт списка по имени доступны отдельно.'});
  }
}
