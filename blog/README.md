# 博客工具说明

这个目录里的脚本把工作区生成为静态博客，并负责从本地会话记录导出对话。博客本身没有 npm 依赖。

## 日常命令

```powershell
node blog.cjs update    # 导出新对话并重新生成站点
node blog.cjs serve     # 本地预览 http://127.0.0.1:4173/
node blog.cjs check     # 只检查 site/ 里的站内链接
```

单独执行：

```powershell
node blog.cjs sync      # 只导出对话到 content/conversations/
node blog.cjs build     # 只生成 site/
```

本地需要 Node.js 22.15 或更新版本（`zstd` 解压在 22.15 加入）。生成站点本身不需要解压，GitHub Actions 里也只运行 `build`。

## 对话从哪里来

- **DeepSeek Harness**：读取 `DSH_HOME/sessions/*/*/session.v4.jsonl.zstd`（`session.v4.jsonl` 也支持）。每个会话文件由多个 zstd 帧组成，脚本逐帧解压。只读取 `cwd` 等于当前工作区的会话。
- **Codex**：读取 `CODEX_HOME/sessions/**/rollout-*.jsonl` 和 `CODEX_HOME/archived_sessions/**/rollout-*.jsonl`。只读取 `session_meta.cwd` 等于当前工作区的会话；`source.subagent` 子代理记录会被跳过。同一会话的多个续写文件按消息 ID 合并去重。

`DSH_HOME` 默认是 `%USERPROFILE%\.dsh`，`CODEX_HOME` 默认是 `%USERPROFILE%\.codex`。

导出内容：

- 只保留用户与助手的文本正文。系统提示、工具调用、工具结果、运行日志、推理记录都不会进入导出文件。
- 当前正在运行的 DSH 会话会自动跳过（读取 `DSH_SESSION_ID`）。
- 没有助手回复的会话会跳过；例如只留下一条提问但对话被中断的记录不会生成页面。
- Codex 的 `commentary` 阶段会标记为“AI · 过程”，`final_answer` 不标记。
- 用户回答 AI 追问时，会保留追问作为上下文。

每个会话生成一对文件：

- `content/conversations/<slug>.json`：站点构建使用的结构化对话。
- `content/conversations/<slug>.md`：可以直接阅读或引用的 Markdown 版本。

## 配置

所有站点配置都在根目录的 `blog.config.json`：

- `site`：站点标题、描述和首页介绍。
- `conversationTitles`：按会话 ID 指定对话标题；键可以是完整 DSH 会话 ID 或 Codex 会话 ID。
- `hiddenSessions`：不导出、不展示的会话 ID 或 slug。当前搭建博客的那次会话已经列在这里；之后不想公开的会话也加到这里，再运行一次 `sync`。
- `legacyConversations`：早期手动保存的长对话；`1.md`、`2.md`、`3.md` 仍保留为原始文件，并生成阅读页、逐行原文页和 Markdown 副本。
- `fragments`：工作片段目录、列表标题和工作简报的分组配置。
- `articles`：工作区里的 AI 文章与过程文档。`hidden: true` 的条目仍生成页面，但不出现在文章列表里（研究目录和维护方法就是这样）。
- `articleGroups`：文章列表的分组和说明。
- `essays`：短文目录和短文章的列表标题。

## 对话 Markdown 的约定

生成的 `.md` 文件带有简单的前置元数据（标题、来源、会话 ID、时间、模型、消息数），正文按 `**我**` 与 `**AI**` 标注双方，用户发言用引用块。每个文件末尾说明它由自动导出产生。

这些文件会被 `sync` 覆盖；要改标题，改 `blog.config.json` 的 `conversationTitles`，不要直接改生成文件。

## 隐私检查

导出目录会被提交到 Git，因为这些内容需要在不接触本机会话库的 GitHub Actions 中构建。发布前请检查 `content/conversations/*.md`，尤其是：

- 用户消息里是否包含个人信息、密钥、内网地址；
- AI 回答是否引用了不希望公开的内容。

`sync` 不导出工具调用和系统提示，但这不等于自动脱敏。需要隐藏整个会话时，把会话 ID 或 slug 加进 `hiddenSessions`，重新 `sync`，对应文件会被删除。

## 短文

`content/essays/*.md`，跳过 `README.md` 和以 `_` 开头的文件。Front matter 支持 `title`、`date`、`summary`。

## 工作片段与工作简报

`content/fragments/*.md` 是原始对话和成文之间的中间层。每个片段保存一条建议、决定、反馈、问题或计划，并可以指向来源对话和消息锚点：

```md
---
title: 一句话标题
date: 2026-12-18
kind: 建议
status: 待讨论
by: Gemini
source: dsh-284db50e
message: m4
summary: 一句话摘要。
brief: true
---
```

`build` 会生成：

- `site/fragments/index.html`：全部片段；
- `site/fragments/brief.html`：按配置分组汇总的当前工作简报；
- `site/fragments/<slug>.html`：单个片段；
- 根目录的 `工作简报.md`：新对话直接读这个文件。

工作简报只纳入 `brief` 不为 `false`、状态不是“已放弃/已否决/已解决/作废/不再推进”的片段。`kind` 为 `当前` 的片段正文会完整进入简报，其余片段只使用 `summary`。片段页会链接到来源对话；生成对话页中对应消息的标题旁会出现“片段”入口。

`source` 使用对话 slug（如 `dsh-284db50e`），也可以用 `article:<slug>` 指向文章。`message` 使用消息锚点（如 `m4` 或直接写数字 `4`）。

## 构建流程

`build` 步骤：

1. 读取 `blog.config.json`、`content/conversations/*.json`、`content/fragments/*.md`、`content/essays/*.md`、`notes/*.md` 和配置里的文章源文件。
2. 生成首页、对话列表、对话页、片段列表、工作简报、片段页、文章列表、文章页、短文页、笔记卡片页。
3. 为早期 `1.md`、`2.md`、`3.md` 额外生成逐行原文页，支持 `#L行号` 定位。
4. 复制 Markdown 源和本地 Markdown 链接指向的工作区文件到 `site/`。
5. 检查生成页面里所有本地 `href` 和 `src`，有坏链时构建失败。
6. 生成成功后更新根目录的 `工作简报.md`。

`site/` 是生成结果，不提交。GitHub Actions 在 `main` 分支推送后运行 `node blog.cjs build` 并部署到 Pages。

## Markdown 渲染器

`markdown.cjs` 是无依赖的实现，支持本工作区用到的标题、段落、强调、链接、代码、引用、表格、列表、details 和行内公式原文。渲染时会转义原始 HTML；只有旧版对话的 details 块会被识别并递归渲染。未映射到页面或工作区文件的链接会渲染成纯文本并在构建日志里列出，避免页面出现坏链。
