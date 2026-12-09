import { App, ItemView, Menu, Modal, Notice, setIcon, TFile, WorkspaceLeaf } from 'obsidian';
import { EmotionScale, MediaKind, ShelfEntry, ShelfSettings, ShelfTag } from './types';
import { VaultRepository } from './vaultRepository';
import { compareEntries, linkKey, manualLinkKey, SimilarityBreakdown, titleKey } from './similarity';
import { normalizeShikimoriImageUrl } from './shikimoriService';

export const GRAPH_VIEW_TYPE = 'shikishelf-emotion-graph';
export const GRAPH_DETAILS_VIEW_TYPE = 'shikishelf-emotion-graph-details';
const SVG_NS = 'http://www.w3.org/2000/svg';

interface GraphNode { file:TFile; data:ShelfEntry; key:string; x:number; y:number; fingerprint:string }
interface GraphEdge { key:string; left:GraphNode; right:GraphNode; manual:boolean; automatic:boolean; comparison:SimilarityBreakdown|null }
interface SimilarityReport { selected:GraphNode; links:Array<{peer:GraphNode;manual:boolean;automatic:boolean;comparison:SimilarityBreakdown|null}> }

function clamp(value:number,min:number,max:number){return Math.max(min,Math.min(max,value));}
function title(entry:ShelfEntry){return entry.russian||entry.name||String(entry.id);}
function entryFingerprint(entry:ShelfEntry){return JSON.stringify({emotions:entry.emotions??{},tags:[...(entry.userTags??[])].sort()});}
function mathSettingsFingerprint(settings:ShelfSettings){return JSON.stringify({standardEmotionShare:settings.standardEmotionShare,tagInfluence:settings.tagInfluence,scales:settings.scales.map(s=>[s.id,s.name,s.weight??1]),tags:settings.tags.filter(t=>t.includeInEmotionGraph!==false).map(t=>[t.id,t.name]).sort((a,b)=>a[0].localeCompare(b[0]))});}

/** One segmented control with two independently draggable boundaries. */
export function createInfluenceControl(parent:HTMLElement,settings:ShelfSettings,commit:()=>void){
  const wrap=parent.createDiv({cls:'ss-influence-control'});
  const track=wrap.createDiv({cls:'ss-influence-track'});
  const standard=track.createDiv({cls:'ss-influence-segment ss-influence-standard'});
  const custom=track.createDiv({cls:'ss-influence-segment ss-influence-custom'});
  const tags=track.createDiv({cls:'ss-influence-segment ss-influence-tags'});
  const standardHandle=track.createDiv({cls:'ss-influence-handle ss-influence-handle-standard',attr:{role:'slider',tabindex:'0','aria-label':'Граница стандартных и пользовательских эмоций'}});
  const tagHandle=track.createDiv({cls:'ss-influence-handle ss-influence-handle-tags',attr:{role:'slider',tabindex:'0','aria-label':'Граница пользовательских эмоций и тегов'}});
  const legend=wrap.createDiv({cls:'ss-influence-legend'});
  const stdLabel=legend.createDiv(),customLabel=legend.createDiv(),tagLabel=legend.createDiv();
  stdLabel.createSpan({cls:'ss-influence-dot ss-influence-standard'});customLabel.createSpan({cls:'ss-influence-dot ss-influence-custom'});tagLabel.createSpan({cls:'ss-influence-dot ss-influence-tags'});
  const clampBoundaries=()=>{
    const tagShare=clamp(Number(settings.tagInfluence??0.05),0,1);
    const second=(1-tagShare)*100;
    const first=second*clamp(Number(settings.standardEmotionShare??0.7),0,1);
    return {first,second};
  };
  const draw=()=>{
    const {first,second}=clampBoundaries();
    standard.style.width=`${first}%`;custom.style.left=`${first}%`;custom.style.width=`${second-first}%`;tags.style.left=`${second}%`;tags.style.width=`${100-second}%`;
    standardHandle.style.left=`${first}%`;tagHandle.style.left=`${second}%`;
    standardHandle.setAttr('aria-valuemin','0');standardHandle.setAttr('aria-valuemax',String(second));standardHandle.setAttr('aria-valuenow',String(first));
    tagHandle.setAttr('aria-valuemin',String(first));tagHandle.setAttr('aria-valuemax','100');tagHandle.setAttr('aria-valuenow',String(second));
    const standardPct=first,customPct=second-first,tagPct=100-second;
    stdLabel.setText(`Стандартные эмоции · ${standardPct.toFixed(1)}%`);customLabel.setText(`Пользовательские · ${customPct.toFixed(1)}%`);tagLabel.setText(`Теги · ${tagPct.toFixed(1)}%`);
  };
  const setBoundary=(which:'standard'|'tags',value:number)=>{
    const {first:currentFirst,second:currentSecond}=clampBoundaries();
    if(which==='standard')settings.standardEmotionShare=currentSecond?clamp(value,0,currentSecond)/currentSecond:0.7;
    else settings.tagInfluence=1-clamp(value,currentFirst,100)/100;
    draw();
  };
  const bindHandle=(handle:HTMLDivElement,which:'standard'|'tags')=>{
    let dragging=false;
    const fromPointer=(event:PointerEvent)=>{const bounds=track.getBoundingClientRect();if(bounds.width>0)setBoundary(which,(event.clientX-bounds.left)/bounds.width*100);};
    handle.onpointerdown=event=>{event.preventDefault();dragging=true;handle.setPointerCapture(event.pointerId);fromPointer(event);};
    handle.onpointermove=event=>{if(dragging)fromPointer(event);};
    const finish=(event:PointerEvent)=>{if(!dragging)return;dragging=false;if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);commit();};
    handle.onpointerup=finish;handle.onpointercancel=finish;
    handle.onkeydown=event=>{
      const {first,second}=clampBoundaries();const current=which==='standard'?first:second;
      const min=which==='standard'?0:first,max=which==='standard'?second:100;
      let next=current;
      if(event.key==='ArrowLeft'||event.key==='ArrowDown')next-=0.5;
      else if(event.key==='ArrowRight'||event.key==='ArrowUp')next+=0.5;
      else if(event.key==='Home')next=min;
      else if(event.key==='End')next=max;
      else return;
      event.preventDefault();setBoundary(which,next);commit();
    };
  };
  bindHandle(standardHandle,'standard');bindHandle(tagHandle,'tags');
  draw();
  return wrap;
}

export class EmotionGraphView extends ItemView {
  private refreshTimer=0;
  private selectedKey='';
  private selectedEdgeKey='';
  private kindFilter:'all'|MediaKind='all';
  private positions=new Map<string,{x:number;y:number}>();
  private comparisonCache=new Map<string,SimilarityBreakdown|null>();
  private lastNodes:GraphNode[]=[];
  private lastEdges:GraphEdge[]=[];
  constructor(leaf:WorkspaceLeaf,private storage:VaultRepository,private settings:()=>ShelfSettings,private save:()=>Promise<void>){super(leaf);}
  getViewType(){return GRAPH_VIEW_TYPE;}
  getDisplayText(){return 'Эмо-граф';}
  getIcon(){return 'git-fork';}
  async onOpen(){
    this.registerEvent(this.app.metadataCache.on('changed',file=>{if(file.path.startsWith(`${this.settings().libraryPath}/Аниме/`)||file.path.startsWith(`${this.settings().libraryPath}/Манга/`)||file.path.startsWith(`${this.settings().libraryPath}/Книги/`))this.refresh();}));
    await this.draw();
  }
  refresh(){window.clearTimeout(this.refreshTimer);this.refreshTimer=window.setTimeout(()=>void this.draw(),100);}

  private async draw(){
    const root=this.contentEl;root.empty();root.addClass('ss-emograph');
    const toolbar=root.createDiv({cls:'ss-graph-toolbar'});
    const kind=toolbar.createEl('select',{attr:{'aria-label':'Фильтр по типу'}});
    [['all','Все типы'],['anime','Аниме'],['manga','Манга'],['book','Книги']].forEach(([value,label])=>kind.createEl('option',{value,text:label}));
    kind.value=this.kindFilter;
    const selection=toolbar.createSpan({cls:'ss-graph-selection',text:this.selectedKey?'Узел выбран':'Выберите узел'});
    const open=toolbar.createEl('button',{text:'Открыть карточку',attr:{type:'button',disabled:'true'}});
    const similar=toolbar.createEl('button',{text:'Показать похожее',attr:{type:'button',disabled:'true'}});
    const help=root.createDiv({cls:'ss-graph-legend'});
    help.createSpan({cls:'ss-graph-legend-auto',text:'Автоматическое сходство'});help.createSpan({cls:'ss-graph-legend-manual',text:'Ручная связь'});
    const host=root.createDiv({cls:'ss-graph-stage'});
    const svg=document.createElementNS(SVG_NS,'svg');svg.setAttribute('viewBox','0 0 1200 780');svg.setAttribute('role','img');svg.setAttribute('aria-label','Граф сходства произведений');host.appendChild(svg);
    const viewport=document.createElementNS(SVG_NS,'g');svg.appendChild(viewport);
    const linkLayer=document.createElementNS(SVG_NS,'g');viewport.appendChild(linkLayer);
    const nodeLayer=document.createElementNS(SVG_NS,'g');viewport.appendChild(nodeLayer);
    const all=await this.storage.all();
    const rows=all.filter(row=>kind.value==='all'||row.data.kind===kind.value).sort((a,b)=>title(a.data).localeCompare(title(b.data),'ru'));
    const n=rows.length,cx=600,cy=390,R=Math.min(330,Math.max(100,72+Math.sqrt(n)*30));
    const nodes:GraphNode[]=rows.map((row,index)=>{
      let pos=this.positions.get(titleKey(row.data));
      if(!pos){const angle=2*Math.PI*index/Math.max(n,1)-Math.PI/2;pos={x:cx+Math.cos(angle)*R,y:cy+Math.sin(angle)*R};this.positions.set(titleKey(row.data),pos);}
      return{...row,key:titleKey(row.data),x:pos.x,y:pos.y,fingerprint:entryFingerprint(row.data)};
    });
    const mathFingerprint=mathSettingsFingerprint(this.settings());
    const manual=new Set(this.settings().manualEmotionLinks??[]);
    const threshold=clamp(Number(this.settings().similarityThreshold??0.75),0,1);
    const edges:GraphEdge[]=[];
    for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){
      const left=nodes[i],right=nodes[j],key=linkKey(left.key,right.key),isManual=manual.has(key);
      const cacheKey=`${key}|${left.fingerprint}|${right.fingerprint}|${mathFingerprint}`;
      let comparison=this.comparisonCache.get(cacheKey);
      if(comparison===undefined&&!this.comparisonCache.has(cacheKey)){comparison=compareEntries(left.data,right.data,this.settings().scales,this.settings().tags,this.settings());this.comparisonCache.set(cacheKey,comparison);}
      const automatic=Boolean(comparison&&comparison.score>=threshold);
      if(isManual||automatic)edges.push({key,left,right,manual:isManual,automatic,comparison:comparison??null});
    }
    if(this.comparisonCache.size>Math.max(20000,nodes.length*(nodes.length-1)))this.comparisonCache.clear();
    this.lastNodes=nodes;this.lastEdges=edges;
    if(!nodes.some(node=>node.key===this.selectedKey))this.selectedKey='';
    let tx=0,ty=0,zoom=1,panning=false,dragged=false,dragNode:GraphNode|null=null,lastX=0,lastY=0;
    const groups=new Map<string,SVGGElement>(),lines=new Map<string,SVGLineElement>();
    const transform=()=>viewport.setAttribute('transform',`translate(${tx} ${ty}) scale(${zoom})`);
    const updateEdge=(edge:GraphEdge)=>{const line=lines.get(edge.key);if(!line)return;line.setAttribute('x1',String(edge.left.x));line.setAttribute('y1',String(edge.left.y));line.setAttribute('x2',String(edge.right.x));line.setAttribute('y2',String(edge.right.y));};
    for(const edge of edges){
      const line=document.createElementNS(SVG_NS,'line');line.setAttribute('class',`ss-graph-edge${edge.manual?' is-manual':''}${edge.automatic?' is-automatic':''}`);line.setAttribute('data-score',edge.comparison?String(edge.comparison.score):'');line.setAttribute('tabindex','0');line.setAttribute('aria-label',`${title(edge.left.data)} — ${title(edge.right.data)}${edge.manual?' · ручная связь':''}`);
      line.onpointerdown=event=>{event.stopPropagation();dragged=false;this.selectedEdgeKey=edge.key;this.selectedKey=edge.left.key;selection.setText(`${title(edge.left.data)} ↔ ${title(edge.right.data)}`);similar.disabled=false;open.disabled=false;line.classList.add('is-selected');};
      line.onclick=event=>{event.stopPropagation();this.selectedEdgeKey=edge.key;void this.showReport(edge.left,edges,nodes);};
      linkLayer.appendChild(line);lines.set(edge.key,line);updateEdge(edge);
    }
    for(const node of nodes){
      const group=document.createElementNS(SVG_NS,'g');group.setAttribute('class',`ss-graph-node${node.key===this.selectedKey?' is-selected':''}`);group.setAttribute('data-key',node.key);group.setAttribute('transform',`translate(${node.x} ${node.y})`);group.setAttribute('tabindex','0');group.setAttribute('role','button');group.setAttribute('aria-label',title(node.data));
      const radius=clamp(7+Math.sqrt(edges.filter(edge=>edge.left.key===node.key||edge.right.key===node.key).length),7,17);
      const circle=document.createElementNS(SVG_NS,'circle');circle.setAttribute('r',String(radius));group.appendChild(circle);
      const label=document.createElementNS(SVG_NS,'text');label.setAttribute('x',String(radius+5));label.setAttribute('y','4');label.textContent=title(node.data).slice(0,34);group.appendChild(label);
      group.onpointerdown=event=>{event.stopPropagation();dragNode=node;dragged=false;lastX=event.clientX;lastY=event.clientY;this.selectNode(node,selection,open,similar);svg.setPointerCapture(event.pointerId);};
      group.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void this.app.workspace.getLeaf(false).openFile(node.file);}else if(event.key===' '){event.preventDefault();this.selectNode(node,selection,open,similar);}};
      group.ondblclick=()=>void this.app.workspace.getLeaf(false).openFile(node.file);
      group.oncontextmenu=event=>{event.preventDefault();this.selectNode(node,selection,open,similar);const menu=new Menu();menu.addItem(item=>item.setTitle('Открыть карточку').setIcon('file-text').onClick(()=>void this.app.workspace.getLeaf(false).openFile(node.file)));menu.addItem(item=>item.setTitle('Показать похожее').setIcon('git-fork').onClick(()=>void this.showReport(node,edges,nodes)));menu.showAtMouseEvent(event);};
      nodeLayer.appendChild(group);groups.set(node.key,group);
    }
    svg.onpointerdown=event=>{if(event.target!==svg&&event.target!==host)return;panning=true;dragged=false;lastX=event.clientX;lastY=event.clientY;svg.setPointerCapture(event.pointerId);};
    svg.onpointermove=event=>{
      if(dragNode){const rect=svg.getBoundingClientRect(),px=(event.clientX-rect.left)*1200/rect.width,py=(event.clientY-rect.top)*780/rect.height;dragNode.x=(px-tx)/zoom;dragNode.y=(py-ty)/zoom;this.positions.set(dragNode.key,{x:dragNode.x,y:dragNode.y});groups.get(dragNode.key)?.setAttribute('transform',`translate(${dragNode.x} ${dragNode.y})`);edges.forEach(updateEdge);if(Math.abs(event.clientX-lastX)+Math.abs(event.clientY-lastY)>2)dragged=true;lastX=event.clientX;lastY=event.clientY;}
      else if(panning){const rect=svg.getBoundingClientRect();tx+=(event.clientX-lastX)*1200/rect.width;ty+=(event.clientY-lastY)*780/rect.height;if(Math.abs(event.clientX-lastX)+Math.abs(event.clientY-lastY)>2)dragged=true;lastX=event.clientX;lastY=event.clientY;transform();}
    };
    svg.onpointerup=()=>{dragNode=null;panning=false;};svg.onpointercancel=()=>{dragNode=null;panning=false;};
    svg.onwheel=event=>{event.preventDefault();zoom=clamp(zoom*(event.deltaY<0?1.1:0.9),0.35,3);transform();};
    open.onclick=()=>{const node=nodes.find(item=>item.key===this.selectedKey);if(node)void this.app.workspace.getLeaf(false).openFile(node.file);};
    similar.onclick=()=>{const node=nodes.find(item=>item.key===this.selectedKey);if(node)void this.showReport(node,edges,nodes);};
    kind.onchange=()=>{this.kindFilter=kind.value as 'all'|MediaKind;this.selectedEdgeKey='';void this.draw();};
    transform();
    if(!nodes.length)host.createDiv({cls:'ss-graph-empty',text:'В медиатеке пока нет произведений.'});
    else if(!edges.length)host.createDiv({cls:'ss-graph-empty',text:'Связей пока нет. Заполните базовые эмоциональные шкалы у тайтлов или создайте ручную связь.'});
  }

  private selectNode(node:GraphNode,label:HTMLElement,open:HTMLButtonElement,similar:HTMLButtonElement){
    this.selectedKey=node.key;this.selectedEdgeKey='';label.setText(title(node.data));open.disabled=false;similar.disabled=false;
    this.contentEl.querySelectorAll('.ss-graph-node.is-selected').forEach(element=>element.classList.remove('is-selected'));
    this.contentEl.querySelector(`.ss-graph-node[data-key="${CSS.escape(node.key)}"]`)?.classList.add('is-selected');
  }
  async showSimilarFor(kind:MediaKind,id:number|string){this.kindFilter='all';await this.draw();const node=this.lastNodes.find(item=>item.data.kind===kind&&String(item.data.id)===String(id));if(node){this.selectedKey=node.key;await this.showReport(node,this.lastEdges,this.lastNodes);}}
  private async showReport(node:GraphNode,edges:GraphEdge[],nodes:GraphNode[]){
    const links=edges.filter(edge=>edge.left.key===node.key||edge.right.key===node.key).map(edge=>({peer:edge.left.key===node.key?edge.right:edge.left,manual:edge.manual,automatic:edge.automatic,comparison:edge.comparison}));
    const report:SimilarityReport={selected:node,links};
    let leaf=this.app.workspace.getLeavesOfType(GRAPH_DETAILS_VIEW_TYPE)[0];
    if(!leaf)leaf=this.app.workspace.getRightLeaf(false)??this.app.workspace.getLeaf('split','vertical');
    await leaf.setViewState({type:GRAPH_DETAILS_VIEW_TYPE,active:true});await this.app.workspace.revealLeaf(leaf);
    const view=leaf.view as EmotionGraphDetailsView;view.setReport(report);
  }
}

export class EmotionGraphDetailsView extends ItemView {
  private report:SimilarityReport|null=null;
  constructor(leaf:WorkspaceLeaf){super(leaf);}
  getViewType(){return GRAPH_DETAILS_VIEW_TYPE;}
  getDisplayText(){return 'Похожие произведения';}
  getIcon(){return 'git-fork';}
  async onOpen(){this.draw();}
  setReport(report:SimilarityReport){this.report=report;this.draw();}
  private draw(){
    const root=this.contentEl;root.empty();root.addClass('ss-graph-details');
    if(!this.report){root.createEl('p',{cls:'ss-muted',text:'Выберите произведение в эмо-графе и нажмите «Показать похожее».'});return;}
    const selected=this.report.selected.data;const titleEl=root.createEl('h3',{text:title(selected)});
    const poster=normalizeShikimoriImageUrl((selected as any).poster??selected.image?.original);
    if(poster){const image=root.createEl('img',{cls:'ss-graph-details-poster',attr:{src:poster,alt:title(selected),loading:'lazy'}});image.onerror=()=>image.remove();}
    root.createEl('p',{cls:'ss-graph-details-count',text:`Связи: ${this.report.links.length}`});
    if(!this.report.links.length){root.createEl('p',{cls:'ss-muted',text:'Для этого тайтла связей нет.'});return;}
    for(const link of this.report.links){
      const section=root.createDiv({cls:'ss-graph-detail-link'});section.createEl('h4',{text:title(link.peer.data)});
      const type=link.manual&&link.automatic?'Ручная и автоматическая':link.manual?'Ручная':'Автоматическая';
      section.createDiv({cls:'ss-graph-detail-relation',text:`Тип связи: ${type}`});
      const result=link.comparison;
      if(!result){section.createDiv({cls:'ss-graph-detail-score',text:'Коэффициент: нет сопоставимых данных'});continue;}
      section.createDiv({cls:'ss-graph-detail-score',text:`Итоговый коэффициент: ${(result.score*100).toFixed(1)}%`});
      section.createDiv({cls:'ss-graph-detail-completeness',text:`Данные: стандартные шкалы ${result.standardScales.length}/3 · пользовательские ${result.customScales.length} · общие теги ${result.commonTags.length} из ${result.totalParticipatingTags}`});
      section.createDiv({cls:'ss-graph-detail-weights',text:`Вклад: стандартные ${(result.effectiveStandardWeight*100).toFixed(1)}% · пользовательские ${(result.effectiveCustomWeight*100).toFixed(1)}% · теги ${(result.effectiveTagWeight*100).toFixed(1)}%`});
      if(result.emotionScore!==null)section.createDiv({cls:'ss-graph-detail-subtotal',text:`Эмоции: ${(result.emotionScore*100).toFixed(1)}%`});
      if(result.standardScales.length){section.createEl('strong',{text:'Стандартные шкалы'});result.standardScales.forEach(scale=>section.createDiv({cls:'ss-graph-detail-row',text:`${scale.name}: ${scale.left} и ${scale.right} → ${(scale.similarity*100).toFixed(1)}% · вес ${scale.weight.toFixed(1)}`}));}
      if(result.customScales.length){section.createEl('strong',{text:'Общие пользовательские шкалы'});result.customScales.forEach(scale=>section.createDiv({cls:'ss-graph-detail-row',text:`${scale.name}: ${scale.left} и ${scale.right} → ${(scale.similarity*100).toFixed(1)}% · вес ${scale.weight.toFixed(1)}`}));}
      if(result.tagScore!==null)section.createDiv({cls:'ss-graph-detail-row',text:`Теги Жаккара: ${result.commonTags.length}/${result.totalParticipatingTags} → ${(result.tagScore*100).toFixed(1)}% · общие: ${result.commonTagNames.join(', ')||'нет'} · первый тайтл: ${result.leftTagNames.join(', ')||'нет'} · второй тайтл: ${result.rightTagNames.join(', ')||'нет'}`});
    }
  }
}

export class ManualLinkModal extends Modal {
  constructor(app:App,private storage:VaultRepository,private settings:()=>ShelfSettings,private save:()=>Promise<void>,private current:ShelfEntry){super(app);}
  async onOpen(){
    this.modalEl.addClass('ss-modal');this.titleEl.setText('Создать связь');
    const search=this.contentEl.createEl('input',{attr:{type:'search',placeholder:'Найти произведение…','aria-label':'Поиск произведения'}});
    const list=this.contentEl.createDiv({cls:'ss-manual-link-list'});const rows=await this.storage.all();
    const draw=()=>{list.empty();const query=search.value.trim().toLocaleLowerCase();const candidates=rows.filter(row=>titleKey(row.data)!==titleKey(this.current)&&`${title(row.data)} ${row.data.name}`.toLocaleLowerCase().includes(query)).sort((a,b)=>title(a.data).localeCompare(title(b.data),'ru')).slice(0,100);
      if(!candidates.length){list.createDiv({cls:'ss-muted',text:'Другие произведения не найдены.'});return;}
      for(const row of candidates){const key=manualLinkKey(this.current,row.data);const exists=(this.settings().manualEmotionLinks??[]).includes(key);const item=list.createDiv({cls:'ss-manual-link-item'});item.createDiv({text:title(row.data)});const button=item.createEl('button',{text:exists?'Удалить связь':'Связать'});button.onclick=async()=>{const links=new Set(this.settings().manualEmotionLinks??[]);if(exists)links.delete(key);else links.add(key);this.settings().manualEmotionLinks=[...links];await this.save();this.close();new Notice(exists?'Ручная связь удалена.':'Ручная связь создана.');};}
    };
    search.oninput=draw;draw();
  }
}
