const fs=require('fs')
process.chdir(__dirname)
const read=p=>fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n')
const sources=[null,...['1.md','2.md'].map(p=>read(p).split('\n'))]
const cards=fs.readdirSync('notes').filter(p=>/^\d+\.md$/.test(p)).map(p=>{
 const raw=read('notes/'+p), [title,tag,body,,quote,ref,,note,,links]=raw.trim().split(/\n\n/)
 const [,f,a,b]=ref.match(/\.\.\/(\d).md#L(\d+)-L(\d+)/)
 if(!sources[f][b-1]&&+b>sources[f].length)throw Error(ref)
 if(!sources[f].slice(a-1,+b).join('\n').includes(quote.slice(2).replace(/…$/,''))) throw Error(p+' 引文已变化')
 return {id:p.split('.')[0],title:title.slice(2),tag:tag.split(' · [')[0],body,quote:quote.slice(2),ref:ref.split(']')[0].slice(1),f,a:+a,b:+b,note,links:[...links.matchAll(/\((\d+)\.md\)/g)].map(m=>m[1]),raw}
})
for(const c of cards)for(const n of c.links)if(!cards.some(x=>x.id===n))throw Error(n)
const link=c=>'['+c.title+'](notes/'+c.id+'.md)'
const route=s=>s.split(' ').map(n=>link(cards.find(c=>c.id===n))).join(' → ')
require('./essay.cjs')
fs.writeFileSync('README.md',`# 智能理论研究笔记

**工作简报**　[当前工作简报](工作简报.md)　新对话先读这里：原始对话、工作片段与成文的当前状态。

**智能理论序**　[我们真的知道如何认识智能吗？](我们真的知道如何认识智能吗.html) · [Markdown 原稿](我们真的知道如何认识智能吗.md)　从软件工程切入，研究智能如何形成、怎样被运用，又怎样改变下一代智能的学习条件。

**形式化与方法**　[智能理论的猜想与研究方法](智能理论的猜想与研究方法.html) · [Markdown 原稿](智能理论的猜想与研究方法.md)　记录从假定、形式化尝试、遇到的阻碍到方法论转向的演化轨迹与开放问题。

**理论与业界重审**　[重审智能理论与当代 AI 业界](重审智能理论与当代AI业界.html) · [Markdown 原稿](重审智能理论与当代AI业界.md)　用耦合框架重审历史上的代表性智能理论，拆解 2025–2026 年 AI 业界现场并追问未解难题。

**第四篇 · 修订草稿**　[从环境结构推导现有的智能理论与现象](从环境结构推导现有的智能理论与现象.html) · [Markdown 原稿](从环境结构推导现有的智能理论与现象.md)　同一道程序题，机器为什么接着出了四个选项？从人留下的文字、模型的训练和人的选择，推导预测、组合泛化与学习的条件，再追问社会怎样识别智能。

**入门篇**　[智能在哪里？](智能在哪里.html) · [Markdown 原稿](智能在哪里.md)　从一张早餐小票到智能、环境与目标的耦合。

**案例**　[评测固定了什么？](评测固定了什么.html) · [Markdown 原稿](评测固定了什么.md)　从隐藏验收条件到训练反馈，分析评价者的观察限制和可检验的预测。

用 [离线阅读页](阅读.html) 搜索、选编和查看原文。也可以直接点下面的 Markdown 链接。

**从一个问题开始**　如果把模型中的一层当作智能体，谁构成它的环境，谁决定它的目标，又是谁在评价它？从 08 入手，沿 12 和 17 分别追问。

## 阅读路线

- **理论如何变化**　${route('01 07 08 17')}
- **目标从哪里来**　${route('19 11 12')}
- **从尺度律到迁移实验**　${route('02 03 04 15')}
- **层的学习动力学**　${route('09 10 14')}
- **人机如何共同理解任务**　${route('05 06 13 16 18')}

## 主题索引

${[...new Set(cards.map(c=>c.tag.split(' · ')[0]))].map(t=>'### '+t+'\n\n'+cards.filter(c=>c.tag.startsWith(t+' ·')).map(c=>'- '+link(c)+'　'+c.tag.split(' · ')[1]).join('\n')).join('\n\n')}

## 来源与维护

[对话一](1.md) 和 [对话二](2.md) 第 2–5023 行相同，共同部分引用第一份。第 5024 行起，第一份讨论目标与优化器，第二份讨论 LLM 和有限评价者。引文来自对话双方，正文为整理，批注为后加建议。原对话里的外部资料和计算尚未独立核验。

前三篇主文的 AI 参与情况、思想归属与我的评价见 [AI 使用说明](AI使用说明.html)（[Markdown 原稿](AI使用说明.md)）。第四篇由 Codex 起草，另见[写作讨论节录](第四篇写作讨论.md)和该篇文末的归属说明。

[维护方法](AGENTS.md) · [修订记录](更新.md)

## 工作片段

原始对话和成文之间有一层工作片段，保存对话中提出的建议、决定、未决问题和计划。新对话先读 [工作简报](工作简报.md)；片段源文件在 \`content/fragments/\`。\`node blog.cjs build\` 会从片段自动汇总工作简报。

## 博客

工作区可以生成为个人博客，展示三类内容：我与 AI 的对话、我指挥 AI 写成的文章，以及我的短文。

- \`node blog.cjs sync\` 从 DeepSeek Harness 与 Codex 的 ToI 会话自动导出对话到 \`content/conversations/\`。
- \`node blog.cjs build\` 生成静态站点到 \`site/\`；\`node blog.cjs serve\` 可在本地预览。
- 短文放在 \`content/essays/\`，站点配置在 \`blog.config.json\`，发布方式见 \`.github/workflows/pages.yml\`。

自动导出只保留提问与回答正文，省略系统提示、工具调用和运行日志；正在进行的会话自动跳过。发布前可检查 \`content/conversations/\`，并把不想展示的会话 ID 写入 \`blog.config.json\` 的 \`hiddenSessions\`。
`)
fs.writeFileSync('阅读.html',read('reader.tpl').replace('/*DATA*/',()=>JSON.stringify({cards,sources}).replaceAll('<','\\u003c')))
console.log(cards.length+' 条引文与关联已检查')
