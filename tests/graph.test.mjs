import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({ stdin: { contents: 'export * from "./src/graphSimulation"; export * from "./src/graphViewport";', resolveDir: process.cwd() }, bundle: true, format: 'esm', platform: 'node', write: false });
const { GraphSimulation, GraphViewport, seedPosition, screenToWorld, moveCamera, fitCamera, segmentVisible } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
const nodes = n => Array.from({ length:n }, (_, i) => ({ key:String(i), ...seedPosition(i,n) }));
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-7, `${a} != ${b}`);

test('isolated 400-node graph occupies world space, stays separated and sleeps', () => {
 const list=nodes(400), sim=new GraphSimulation(list,[]);
 for(let i=0;i<2100&&sim.active;i++)sim.step();
 assert.equal(sim.active,false);
 assert.ok(Math.max(...list.map(n=>n.x))-Math.min(...list.map(n=>n.x))>1500);
 let minimum=Infinity;
 for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)minimum=Math.min(minimum,Math.hypot(list[i].x-list[j].x,list[i].y-list[j].y));
 assert.ok(minimum>30, String(minimum));
 const before=JSON.stringify(list);sim.step();assert.equal(JSON.stringify(list),before);
 sim.wake();assert.equal(sim.active,true);
});
test('springs attract only their endpoints; weights depend on degree', () => {
 const a={key:'a',x:-500,y:0},b={key:'b',x:500,y:0},c={key:'c',x:0,y:300};
 const sim=new GraphSimulation([a,b,c],[{left:a,right:b,strength:1}]);
 for(let i=0;i<700;i++)sim.step();
 assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<160);
 near(c.x,0);near(c.y,300);assert.ok(sim.mass(a)>sim.mass(c));assert.ok(sim.mass(a)<=4);
 const strong=new GraphSimulation([{key:'x',x:0,y:0},{key:'y',x:600,y:0}],[]);
 strong.pinned=strong.nodes[0];strong.wake();strong.step();near(strong.nodes[0].x,0);
});
test('coincident nodes separate without NaN',()=>{
 const list=Array.from({length:30},(_,i)=>({key:String(i),x:0,y:0}));const sim=new GraphSimulation(list,[]);
 for(let i=0;i<800;i++)sim.step();
 for(const n of list)assert.ok(Number.isFinite(n.x)&&Number.isFinite(n.y));
 let minimum=Infinity;for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)minimum=Math.min(minimum,Math.hypot(list[i].x-list[j].x,list[i].y-list[j].y));
 assert.ok(minimum>28,String(minimum));
});
test('400 and 1000 sparse graphs: finite coordinates and bounded timestep cost',()=>{
 for(const count of [400,1000]){
  const list=nodes(count), springs=list.slice(1).map((right,i)=>({left:list[i],right,strength:0.8}));
  const sim=new GraphSimulation(list,springs);const start=performance.now();
  for(let i=0;i<60;i++)sim.step();
  const elapsed=performance.now()-start;console.log(`${count} nodes: ${(elapsed/60).toFixed(2)} ms/step`);
  assert.ok(elapsed<12000);assert.ok(list.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
 }
});
test('camera anchors pinch/wheel, fit includes nodes, clipping keeps crossing edges',()=>{
 const camera={x:32,y:-17,zoom:0.4},before={x:200,y:130},after={x:260,y:180};
 const anchor=screenToWorld(before,camera,800,600);moveCamera(camera,before,after,2,800,600);
 const actual=screenToWorld(after,camera,800,600);near(actual.x,anchor.x);near(actual.y,anchor.y);
 const list=nodes(1000),fit=fitCamera(list,360,640);
 for(const n of list){assert.ok(Math.abs((n.x-fit.x)*fit.zoom)<180);assert.ok(Math.abs((n.y-fit.y)*fit.zoom)<320);}
 assert.equal(segmentVisible({x:-10,y:5},{x:20,y:5},0,0,10,10),true);
 assert.equal(segmentVisible({x:-10,y:-5},{x:20,y:-5},0,0,10,10),false);
});

class Element {
 constructor(tag='svg'){this.tag=tag;this.children=[];this.dataset={};this.style={};this.attributes={};this.listeners={};this.captured=new Set();this.classList={toggle(){}};this.width=800;this.height=600;}
 setAttribute(k,v){this.attributes[k]=v;} appendChild(el){el.parent=this;this.children.push(el);} remove(){this.parent.children=this.parent.children.filter(x=>x!==this);}
 querySelector(tag){return this.children.find(x=>x.tag===tag);}
 getBoundingClientRect(){return {left:0,top:0,width:this.width,height:this.height};}
 addEventListener(k,f){this.listeners[k]=f;}removeEventListener(k){delete this.listeners[k];}
 setPointerCapture(id){this.captured.add(id);} hasPointerCapture(id){return this.captured.has(id);}releasePointerCapture(id){this.captured.delete(id);}
 fire(type,id,x,y){this.listeners[type]?.({pointerId:id,clientX:x,clientY:y,pointerType:'touch',button:0,preventDefault(){},target:this});}
}
test('pointer gestures: tap, drag, pinch, cancellation, resize and disposal',()=>{
 const frames=new Map();let sequence=0,resize;
 globalThis.document={createElementNS:(_,tag)=>new Element(tag)};
 globalThis.ResizeObserver=class{constructor(callback){resize=callback;}observe(){}disconnect(){}};
 globalThis.requestAnimationFrame=callback=>{frames.set(++sequence,callback);return sequence;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
 const svg=new Element(),viewport=new Element('g'),nodeLayer=new Element('g'),linkLayer=new Element('g');
 const camera={x:0,y:0,zoom:1},node={key:'one',x:0,y:0};let selections=0;
 const runtime=new GraphViewport(svg,viewport,nodeLayer,linkLayer,[node],[],camera,()=>'',()=> 'one',()=>selections++,()=>{},()=>{},()=>{},false,false);
 svg.fire('pointerdown',1,415,300);svg.fire('pointerup',1,415,300);assert.equal(selections,1);
 svg.fire('pointerdown',1,100,100);svg.fire('pointermove',1,150,100);svg.fire('pointerup',1,150,100);
 near(camera.x,-50);assert.equal(runtime.simulation.active,false);
 Object.assign(camera,{x:0,y:0,zoom:1});
 svg.fire('pointerdown',1,100,100);svg.fire('pointerdown',2,200,100);svg.fire('pointermove',2,300,100);
 near(camera.zoom,2);const anchor=screenToWorld({x:200,y:100},camera,800,600);near(anchor.x,-250);near(anchor.y,-200);
 svg.fire('pointerup',2,300,100);svg.fire('pointercancel',1,100,100);assert.equal(selections,1);assert.equal(runtime.simulation.active,false);
 Object.assign(camera,{x:0,y:0,zoom:1});
 svg.fire('pointerdown',1,400,300);svg.fire('pointermove',1,450,300);assert.equal(runtime.simulation.pinned,node);near(node.x,50);
 svg.fire('pointerup',1,450,300);assert.equal(runtime.simulation.pinned,null);assert.equal(runtime.simulation.active,true);assert.equal(selections,1);
 const state=JSON.stringify(camera);svg.width=360;svg.height=640;resize();assert.equal(JSON.stringify(camera),state);near(node.x,50);
 runtime.dispose();assert.equal(frames.size,0);assert.equal(Object.keys(svg.listeners).length,0);
});
test('dense connected nodes retain spacing and bounded degree weights',()=>{
 const list=nodes(50),springs=[];
 for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)springs.push({left:list[i],right:list[j],strength:1});
 const sim=new GraphSimulation(list,springs);for(let i=0;i<1500&&sim.active;i++)sim.step();
 let min=Infinity;for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)min=Math.min(min,Math.hypot(list[i].x-list[j].x,list[i].y-list[j].y));
 assert.ok(min>=sim.radius(list[0])*2,`Minimum spacing: ${min}`);assert.ok(sim.mass(list[0])<=4);
});
test('render culling, selected labels and dense edge batches preserve topology',()=>{
 const frames=new Map();let sequence=0;
 globalThis.document={createElementNS:(_,tag)=>new Element(tag)};
 globalThis.ResizeObserver=class{observe(){}disconnect(){}};
 globalThis.requestAnimationFrame=callback=>{frames.set(++sequence,callback);return sequence;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
 const svg=new Element(),viewport=new Element('g'),nodeLayer=new Element('g'),linkLayer=new Element('g');
 const list=nodes(80),edges=[];
 for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)edges.push({key:`${i}:${j}`,left:list[i],right:list[j],manual:false,automatic:true,comparison:{score:0.9}});
 const camera={x:0,y:0,zoom:0.1};const original=JSON.stringify(edges);
 const runtime=new GraphViewport(svg,viewport,nodeLayer,linkLayer,list,edges,camera,()=>list[0].key,n=>n.key,()=>{},()=>{},()=>{},()=>{},false,false);
 const flush=()=>{const pending=[...frames.values()];frames.clear();for(const f of pending)f(performance.now());};flush();
 assert.equal(linkLayer.children.length,1);assert.equal(linkLayer.children[0].tag,'path');
 assert.equal((linkLayer.children[0].attributes.d.match(/M/g)||[]).length,edges.length);
 assert.equal(nodeLayer.children.filter(g=>g.querySelector('text').style.display!=='none').length,1);
 camera.x=100000;runtime.requestRender();flush();assert.equal(nodeLayer.children.length,1);assert.equal(linkLayer.children.length,0);
 assert.equal(JSON.stringify(edges),original);assert.equal(runtime.simulation.active,false);runtime.dispose();
});
