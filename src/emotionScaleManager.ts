import { App, Modal } from 'obsidian';
import { isBuiltinEmotionScale, ShelfSettings } from './types';

export class EmotionScaleManager extends Modal {
  constructor(app:App,private settings:()=>ShelfSettings,private save:()=>Promise<void>,private refresh:()=>void=()=>{}){super(app);}
  onOpen(){
    this.titleEl.setText('Эмоциональные шкалы');
    const root=this.contentEl;
    const list=root.createDiv({cls:'ss-scale-list'});
    const draw=()=>{
      list.empty();
      for(const s of this.settings().scales){
        const row=list.createDiv({cls:'ss-scale-row'});
        if(isBuiltinEmotionScale(s)){
          row.addClass('ss-scale-builtin');
          row.createEl('strong',{text:s.name});
          row.createEl('span',{text:s.description});
          const weight=row.createEl('input',{attr:{type:'number',min:'0',max:'3',step:'0.1',value:String(s.weight??1),'aria-label':`Вес шкалы ${s.name}`}});
          weight.onchange=()=>{s.weight=Math.max(0,Math.min(3,Number(weight.value)||0));weight.value=String(s.weight);void this.save();this.refresh();};
          row.createEl('span',{text:'Встроенная шкала'});
          continue;
        }
        const name=row.createEl('input',{attr:{value:s.name,placeholder:'Название'}});
        const desc=row.createEl('input',{attr:{value:s.description,placeholder:'Описание'}});
        const color=row.createEl('input',{attr:{type:'color',value:s.color}});
        const weight=row.createEl('input',{attr:{type:'number',min:'0',max:'3',step:'0.1',value:String(s.weight??1),'aria-label':`Вес шкалы ${s.name}`}});
        const toggle=row.createEl('label',{cls:'ss-scale-enabled'});
        const check=toggle.createEl('input',{attr:{type:'checkbox'}});check.checked=s.enabled!==false;toggle.createSpan({text:'Показывать'});
        const del=row.createEl('button',{text:'Удалить'});
        const changed=()=>{void this.save();this.refresh();};
        name.onchange=()=>{s.name=name.value;changed();};desc.onchange=()=>{s.description=desc.value;changed();};color.onchange=()=>{s.color=color.value;changed();};weight.onchange=()=>{s.weight=Math.max(0,Math.min(3,Number(weight.value)||0));weight.value=String(s.weight);changed();};check.onchange=()=>{s.enabled=check.checked;changed();};
        del.onclick=()=>{this.settings().scales=this.settings().scales.filter(x=>x.id!==s.id);changed();draw();};
      }
    };
    draw();
    const add=root.createEl('button',{text:'Добавить шкалу'});
    add.onclick=()=>{this.settings().scales.push({id:crypto.randomUUID(),name:'Новая шкала',description:'',color:'#a78bfa',enabled:true,weight:1});void this.save();this.refresh();draw();};
  }
}
