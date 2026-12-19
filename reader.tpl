<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>智能理论 · 研究笔记</title>
<style>
body{margin:auto;max-width:800px;padding:0 5% 10vh;background:#f7f6f1;color:#203831;font:16px/1.85 system-ui}header{position:sticky;top:0;background:#f7f6f1;padding:14px 0;border-bottom:1px solid #ccc}button,input{font:inherit;border:1px solid #bbc9c1;border-radius:6px;background:white;color:#185e51;padding:3px 10px;margin:3px;cursor:pointer}input{width:min(80%,330px);cursor:text}button:hover,.on{background:#185e51;color:white}article{padding:24px 0;border-bottom:1px solid #ccc}h2{font: bold 23px/1.5 serif;margin:8px 0}small,summary,a{color:#226658}summary{cursor:pointer}aside{background:#efece0;padding:12px}blockquote{border-left:3px solid #a9bca6;margin:16px 0;padding-left:16px;color:#53655b}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:55vh;overflow:auto;background:white;padding:12px;font:14px/1.75 system-ui}
</style>
<h1>智能理论 <small> / 研究笔记</small></h1>
<header><input id="q" type="search" placeholder="搜笔记、编号、批注"><label><input type="checkbox" id="full" style="width:auto">含原文</label><br><button id="all">全部</button><button id="pick"></button><button id="save">导出选编 Markdown</button><small id="count"></small></header><main></main>
<script>
const {cards,sources}=/*DATA*/,by=n=>cards.find(c=>c.id===n),$=s=>document.querySelector(s)
let ids=[],selected=false
try{ids=JSON.parse(localStorage.toiSelection||'[]').filter(by)}catch{}
function add(parent,type,value,fn){const e=document.createElement(type);e.textContent=value;if(fn)e.onclick=fn;parent.append(e);return e}
function draw(){
const m=$('main');m.replaceChildren()
const k=$('#q').value.trim().toLowerCase()
const list=(selected?ids.map(by):cards).filter(c=>c.raw.toLowerCase().includes(k)||($('#full').checked&&sources[c.f].slice(c.a-1,c.b).join('\n').toLowerCase().includes(k)))
$('#pick').textContent='按选择顺序阅读 · '+ids.length
$('#count').textContent=list.length+' 篇'
$('#save').disabled=!ids.length
$('#pick').className=selected?'on':''
$('#all').className=selected?'':'on'
if(!list.length)add(m,'p',selected&&!ids.length?'在全部笔记中点「加入选编」，即可组合阅读。':'没有匹配的笔记。')
for(const c of list){
const a=add(m,'article',''),i=ids.indexOf(c.id)
add(a,'small',c.tag+'　')
add(a,'button',i<0?'＋ 加入选编':'移出选编 '+(i+1),()=>{if(i<0)ids.push(c.id);else ids.splice(i,1);try{localStorage.toiSelection=JSON.stringify(ids)}catch{}draw()})
add(a,'h2',c.title);add(a,'p',c.body);add(a,'blockquote',c.quote)
const d=add(a,'details','');add(d,'summary','查看原文 · '+c.ref)
d.ontoggle=()=>{if(d.open&&!d.querySelector('pre'))add(d,'pre',sources[c.f].slice(c.a-1,c.b).map((x,j)=>(j+c.a)+'  '+x).join('\n'))}
add(a,'aside','整理批注　'+c.note)
for(const n of c.links)add(a,'button',by(n).title,()=>{selected=false;$('#q').value=n+' · '+by(n).title.split(' · ')[1];$('#full').checked=false;draw();scrollTo(0,0)})
const l=add(a,'a','打开笔记与更新');l.href='notes/'+c.id+'.md'
}}
$('#q').oninput=$('#full').onchange=draw
for(const mode of ['all','pick'])$('#'+mode).onclick=()=>{selected=mode==='pick';$('#q').value='';draw();scrollTo(0,0)}
$('#save').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([ids.map(n=>by(n).raw.replaceAll('../','./').replace(/\]\((\d+\.md)\)/g,'](notes/$1)')).join('\n---\n\n')],{type:'text/markdown'}));a.download='智能理论选编.md';a.click()}
draw()
</script></html>
