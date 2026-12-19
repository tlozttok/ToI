// 将文章用到的 Markdown 段落、表格和引文排成可离线阅读的单页。
const fs = require('node:fs')
const path = require('node:path')
const file = name => path.join(__dirname, name)
const read = name => fs.readFileSync(file(name), 'utf8').replace(/\r\n/g, '\n')
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const sources = [null, read('1.md').split('\n'), read('2.md').split('\n')]
const inline = text => escape(text)
  .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
  .replace(/G_E/g,'G<sub>E</sub>')
  .replace(/G_C\(m\)/g,'G<sub>C</sub>(m)')
  .replace(/\(G_C\)_D\(b\)/g,'(G<sub>C</sub>)<sub>D</sub>(b)')
  .replace(/G_C\(D\[b\]\)/g,'G<sub>C</sub>(D[b])')
  .replace(/L底/g,'L<sub>底</sub>')
  .replace(/\[([^\]]+)\]\((https:\/\/[^\s"()]+)\)/g,'<a href="$2">$1</a>')
  .replace(/\[([^\]]+)\]\((智能在哪里|我们真的知道如何认识智能吗|评测固定了什么|智能理论的猜想与研究方法|重审智能理论与当代AI业界|从环境结构推导智能的基本原理|从环境结构推导现有的智能理论与现象|AI使用说明)\.md\)/g,'<a href="$2.html">$1</a>')
  .replace(/\[([^\]]+)\]\((notes\/\d+\.md)\)/g,'<a href="$2">$1</a>')
  .replace(/\[([^\]]+)\]\(([12]|第四篇写作讨论|关于《从环境结构推导智能的基本原理》的反馈)\.md\)/g,'<a href="$2.md">$1</a>')
  .replace(/\[([^\]]+)\]\(([12])\.md#L(\d+)-L(\d+)\)/g, (_,label,f,a,b) => {
    if (+a < 1 || +a > +b || +b > sources[f].length) throw Error(label)
    return '<a href="'+f+'.md#L'+a+'-L'+b+'">'+label+' <small>'+f+'.md · '+(a===b?a:a+'–'+b)+'</small></a>'
  })

function table(block) {
  const cells = line => line.slice(1,-1).split('|').map(x=>inline(x.trim()))
  const [head,,...rows] = block.split('\n').map(cells)
  const tr = (row,tag) => '<tr>'+row.map(x=>'<'+tag+'>'+x+'</'+tag+'>').join('')+'</tr>'
  return '<table><thead>'+tr(head,'th')+'</thead><tbody>'+rows.map(r=>tr(r,'td')).join('')+'</tbody></table>'
}

// 横纵坐标分别为读到的第一位和第二位。虚线表示下游能使用的一种最优分法。
function square(translated,second) {
  const diagonal = translated === second
  const line = diagonal ? 'M20 89 L89 20' : 'M20 104 H188'
  let svg = '<svg viewBox="0 0 208 202" aria-hidden="true"><path d="M48 48H160V160H48Z" fill="none" stroke="#bcb7a9"/><path d="'+line+'" stroke="#ac5329" stroke-width="2" stroke-dasharray="5 4"/>'
  for(let x=0;x<2;x++)for(let y=0;y<2;y++){
    const orig = translated ? x^y : y
    const lit = second ? orig : x^orig
    svg += '<g transform="translate('+(48+x*112)+' '+(160-y*112)+')"><circle r="12" stroke="#135a53" stroke-width="2" fill="'+(lit?'#135a53':'#fffdf8')+'"/><text text-anchor="middle" y="'+(y?-21:32)+'">'+x+y+'</text></g>'
  }
  const score = diagonal ? 75 : 100
  return '<div><b>'+(translated?'改写后':'原来的表示')+' · '+score+' 分</b>'+svg+'</svg></div>'
}
function figure(){
  const panel = second => '<div class="plot">'+square(false,second)+square(true,second)+'</div>'
  return '<figure><figcaption>试着换一个点灯目标</figcaption><input type="checkbox" id="switch"><label for="switch">改为显示原来第二个开关的状态</label>'+panel(false)+panel(true)+'<small>实心点应亮，空心点应灭。虚线上方判为亮。每幅图都选取该条件下得分最高的一种直线分法。</small></figure>'
}
function renderEssay(name, label, sections, withFigure = false) {
const article = read(name+'.md')
let section=0
const html = article.trim().split(/\n\n+/).map(block=>{
  if(block.startsWith('# '))return '<h1>'+inline(block.slice(2))+'</h1>'
  if(block.startsWith('## '))return '<h2 id="s'+(++section)+'">'+inline(block.slice(3))+'</h2>'
  if(block.startsWith('### '))return '<h3>'+inline(block.slice(4))+'</h3>'
  if(/^\*[^*]+\*$/.test(block))return '<div class="subtitle">'+inline(block.slice(1,-1))+'</div>'
  if(block.startsWith('|'))return table(block)
  if(block.startsWith('> '))return '<blockquote>'+block.split('\n').map(s=>inline(s.slice(2).trim())).join('<br>')+'</blockquote>'
  if(block==='---')return '<footer>'
  if(block.startsWith('- '))return '<ul>'+block.split('\n').map(s=>'<li>'+inline(s.slice(2))+'</li>').join('')+'</ul>'
  return '<p>'+inline(block)+'</p>'+(withFigure && block.startsWith('同一次可逆')?figure():'')
}).join('\n')
if(section!==sections || (withFigure && !html.includes('<figure>'))) throw Error(name+' 请检查文章分节及插图位置')
fs.writeFileSync(file(name+'.html'), `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(name)} · 智能理论</title>
<style>
*{box-sizing:border-box}body{background:#fffdf8;color:#242d2c;margin:0;border-top:5px solid #135a53}
article{max-width:42em;margin:4em auto 7em;padding:0 1.35em;font:clamp(17px,1.4vw,20px)/1.95 "Noto Serif SC","Songti SC","SimSun",serif}
header,h2,h3,figure,table,footer{font-family:system-ui,"Microsoft YaHei",sans-serif}
header{font-size:.76em;color:#9a461c;letter-spacing:.2em}
h1{font-size:clamp(2.15em,5vw,3.2em);line-height:1.2;letter-spacing:.025em;margin:.45em 0 .3em}
.subtitle{font-size:1.12em;color:#47645f;margin-bottom:2.6em}
p{margin:1.05em 0}strong,h2,h3,blockquote,b{color:#135a53}
h2{font-size:1.48em;margin:3em 0 1em;line-height:1.5;border-top:1px solid #c7cfca;padding-top:1em}
h3{font-size:1.12em;margin:2em 0 .65em}blockquote{border-left:3px solid #af6038;margin:1.3em 0;padding:.3em 1.1em;background:#f7f4eb}
table{border-collapse:collapse;font-size:.87em;width:100%;margin:1.9em 0;font-variant-numeric:tabular-nums}
th,td{padding:.5em;text-align:center;border-bottom:1px solid #d6dcd8;line-height:1.6}th{background:#e4eeea;color:#194943}th:first-child,td:first-child{text-align:left}
figure{margin:2em 0;background:#f5f3ea;padding:1.1em;text-align:center;font-size:.84em;line-height:1.6}
figcaption{font-weight:bold;font-size:1.2em;margin-bottom:.5em}
label,input{cursor:pointer;accent-color:#135a53}input{width:1.15em;height:1.15em;vertical-align:middle}
.plot{display:flex;justify-content:space-evenly;margin-top:1.3em}.plot div{width:48%;max-width:245px}
svg{display:block;width:100%;font:16px monospace;fill:#404844}
.plot+.plot,#switch:checked~.plot{display:none}#switch:checked~.plot+.plot{display:flex}
small{color:#576960}footer{font-size:.8em;line-height:1.85;color:#475350;margin-top:5em;border-top:1px solid #c7cfca}
ul{padding-left:1.15em}li{margin:.65em 0}a{color:#135a53;text-underline-offset:4px;text-decoration-color:#b6bfb6}
h1,h2,h3{break-after:avoid}table,figure,blockquote{break-inside:avoid}p{orphans:2;widows:2}
@media(max-width:520px){article{margin-top:2em;padding:0 1.1em}figure{padding:.8em .4em}}
@media print{@page{margin:18mm}body{border:0;background:white}article{margin:0 auto;font-size:11.5pt;padding:0}figure{display:none}a{text-decoration:none}}
</style>
<article><header>智能理论　／　${label}</header>
${html}
</footer></article></html>`)
}
renderEssay('我们真的知道如何认识智能吗', '序', 7)
renderEssay('智能理论的猜想与研究方法', '形式化与方法', 8)
renderEssay('重审智能理论与当代AI业界', '理论与业界重审', 5)
renderEssay('从环境结构推导智能的基本原理', '从环境结构推导 · 第四篇草稿', 8)
renderEssay('从环境结构推导现有的智能理论与现象', '现有理论与现象 · 第四篇修订草稿', 9)
renderEssay('智能在哪里', '入门篇', 7, true)
renderEssay('评测固定了什么', '案例', 9)
renderEssay('AI使用说明', '说明', 3)
