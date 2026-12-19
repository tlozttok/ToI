'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { escapeHtml: h, renderMarkdown, renderInlineMarkdown } = require('./markdown.cjs')
const { formatDate, formatDateTime } = require('./sessions.cjs')

// ---- generic helpers --------------------------------------------------------

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

function isBlank(line) {
  return /^[ \t]*$/.test(line)
}

function plainText(markdown) {
  return String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<details[^>]*>[\s\S]*?<\/details>/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function excerpt(value, max = 100) {
  const text = plainText(value)
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text
}

function dateValue(value) {
  if (!value) return 0
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return Date.parse(value + 'T00:00:00+08:00')
  return Date.parse(value) || 0
}

function parseFrontmatter(raw) {
  const text = String(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.startsWith('---\n')) return { data: {}, body: text }
  const end = text.indexOf('\n---\n', 4)
  if (end < 0) return { data: {}, body: text }
  const data = {}
  for (const line of text.slice(4, end).split('\n')) {
    const m = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line.trim())
    if (!m) continue
    let value = m[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1).replace(/\\(["'\\])/g, '$1')
    }
    data[m[1]] = value
  }
  return { data, body: text.slice(end + 5) }
}

function firstHeading(markdown) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = /^[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(lines[i])
    if (m) return { title: plainText(m[1]), line: i }
  }
  return null
}

// Remove the leading H1, or an H2 that repeats the page title. Pages use the
// short title from the config as their H1, so documents do not show it twice.
function stripLeadingHeading(markdown, title) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  while (i < lines.length && isBlank(lines[i])) i++
  if (i >= lines.length) return lines.join('\n')
  const m = /^[ \t]*(#{1,2})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(lines[i])
  if (!m) return lines.join('\n')
  const heading = plainText(m[2]).replace(/\s+/g, '')
  const wanted = plainText(title || '').replace(/\s+/g, '')
  if (m[1].length === 1 || (m[1].length === 2 && heading === wanted)) {
    lines.splice(i, 1)
    while (i < lines.length && isBlank(lines[i])) i++
    return lines.slice(i).join('\n')
  }
  return lines.join('\n')
}

function sourceLines(raw) {
  const lines = String(raw).replace(/\r\n?/g, '\n').split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function rawCopyName(relativePath) {
  return relativePath.replace(/\.md$/i, '.md')
}

// ---- data loading -----------------------------------------------------------

function loadConversations(root, config) {
  const dir = path.join(root, 'content', 'conversations')
  if (!fs.existsSync(dir)) return []
  const hidden = new Set(config.hiddenSessions || [])
  const conversations = []
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue
    const file = path.join(dir, name)
    let value
    try {
      value = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      throw new Error('无法解析对话文件 ' + path.relative(root, file) + '：' + error.message)
    }
    if (value.hidden || value.draft) continue
    if (hidden.has(value.sessionId) || hidden.has(value.slug)) continue
    if (!value.slug || !Array.isArray(value.messages)) {
      throw new Error('对话文件缺少 slug 或 messages：' + path.relative(root, file))
    }
    for (const message of value.messages) {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string') {
        throw new Error('对话消息格式不正确：' + path.relative(root, file))
      }
    }
    const firstUser = value.messages.find(message => message.role === 'user')
    const fileName = name.replace(/\.json$/, '.md')
    conversations.push({
      ...value,
      kind: 'generated',
      excerpt: excerpt(firstUser ? firstUser.text : '', 96),
      userCount: value.messages.filter(message => message.role === 'user').length,
      rawFile: path.join(dir, fileName),
      pageUrl: 'conversations/' + value.slug + '.html',
    })
  }
  for (let i = 0; i < conversations.length; i++) {
    for (let j = 0; j < i; j++) {
      if (conversations[i].slug === conversations[j].slug) {
        throw new Error('对话 slug 重复：' + conversations[i].slug)
      }
    }
  }
  conversations.sort((a, b) => dateValue(b.updatedAt || b.createdAt) - dateValue(a.updatedAt || a.createdAt))
  return conversations
}

function loadArticles(root, config) {
  const articles = []
  const seenSlugs = new Set()
  for (const entry of config.articles || []) {
    const sourceFile = path.join(root, entry.source)
    if (!fs.existsSync(sourceFile)) throw new Error('文章不存在：' + entry.source)
    if (seenSlugs.has(entry.slug)) throw new Error('文章 slug 重复：' + entry.slug)
    seenSlugs.add(entry.slug)
    articles.push({
      ...entry,
      raw: readText(sourceFile),
      sourceFile,
      date: formatDate(entry.date || '') || formatDate(fs.statSync(sourceFile).mtime.toISOString()),
      pageUrl: 'articles/' + entry.slug + '.html',
      rawUrl: 'articles/' + entry.slug + '.md',
    })
  }
  return articles
}

function loadEssays(root, config) {
  const subdir = config.essays?.dir || 'content/essays'
  const dir = path.join(root, subdir)
  if (!fs.existsSync(dir)) return []
  const essays = []
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('_') || name.toLowerCase() === 'readme.md') continue
    const file = path.join(dir, name)
    const raw = readText(file)
    const { data, body } = parseFrontmatter(raw)
    const h1 = firstHeading(body)
    const title = data.title || h1?.title || name.replace(/\.md$/i, '')
    const slug = name.replace(/\.md$/i, '').replace(/\s+/g, '-')
    const date = formatDate(data.date || '') || formatDate(fs.statSync(file).mtime.toISOString())
    const cleanBody = stripLeadingHeading(body, title)
    essays.push({
      slug,
      title,
      date,
      summary: data.summary || excerpt(cleanBody, 90),
      source: path.posix.join(subdir.replace(/\\/g, '/'), name),
      sourceFile: file,
      raw: cleanBody,
      pageUrl: 'essays/' + slug + '.html',
      rawUrl: 'essays/' + slug + '.md',
    })
  }
  essays.sort((a, b) => dateValue(b.date) - dateValue(a.date) || a.title.localeCompare(b.title, 'zh-CN'))
  return essays
}

function loadNotes(root) {
  const dir = path.join(root, 'notes')
  if (!fs.existsSync(dir)) return []
  const notes = []
  for (const name of fs.readdirSync(dir)) {
    const m = /^(\d+)\.md$/.exec(name)
    if (!m) continue
    const file = path.join(dir, name)
    const raw = readText(file)
    const h1 = firstHeading(raw)
    const title = h1?.title || ('笔记 ' + m[1])
    const body = stripLeadingHeading(raw, title)
    const blocks = body.split(/\n{2,}/).map(block => block.trim()).filter(Boolean)
    const meta = plainText(blocks[0] || '')
    const summary = excerpt(blocks[1] || blocks[0] || '', 90)
    notes.push({
      id: m[1],
      title,
      meta,
      summary,
      source: 'notes/' + name,
      sourceFile: file,
      raw,
      body,
      pageUrl: 'notes/' + m[1] + '.html',
      rawUrl: 'notes/' + m[1] + '.md',
    })
  }
  notes.sort((a, b) => Number(a.id) - Number(b.id))
  return notes
}

function loadLegacy(root, config) {
  const legacy = []
  for (const entry of config.legacyConversations || []) {
    const sourceFile = path.join(root, entry.source)
    if (!fs.existsSync(sourceFile)) throw new Error('旧版对话不存在：' + entry.source)
    const raw = readText(sourceFile)
    legacy.push({
      ...entry,
      raw,
      sourceFile,
      date: formatDate(entry.date || '') || formatDate(fs.statSync(sourceFile).mtime.toISOString()),
      kind: 'legacy',
      pageUrl: 'conversations/' + entry.slug + '.html',
      rawUrl: 'conversations/' + entry.slug + '.md',
      sourceUrl: 'sources/' + entry.slug + '.html',
    })
  }
  legacy.sort((a, b) => dateValue(b.date) - dateValue(a.date))
  return legacy
}

function normalizeMessageAnchor(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (/^m\d+$/i.test(text)) return text.toLowerCase()
  if (/^\d+$/.test(text)) return 'm' + text
  return text
}

function anchorLabel(value) {
  return /^m\d+$/i.test(String(value || '')) ? '消息 ' + String(value).slice(1) : String(value || '')
}

function loadFragments(root, config) {
  const subdir = config.fragments?.dir || 'content/fragments'
  const dir = path.join(root, subdir)
  if (!fs.existsSync(dir)) return []
  const fragments = []
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('_') || name.toLowerCase() === 'readme.md') continue
    const file = path.join(dir, name)
    const raw = readText(file)
    const { data, body } = parseFrontmatter(raw)
    if (data.hidden === 'true') continue
    const h1 = firstHeading(body)
    const title = data.title || h1?.title || name.replace(/\.md$/i, '')
    const slug = name.replace(/\.md$/i, '').replace(/\s+/g, '-')
    const date = formatDate(data.date || '') || formatDate(fs.statSync(file).mtime.toISOString())
    fragments.push({
      slug,
      title,
      date,
      kind: data.kind || '其他',
      status: data.status || '',
      by: data.by || '',
      source: data.source || '',
      message: normalizeMessageAnchor(data.message),
      sourceLabel: data.sourceLabel || '',
      summary: data.summary || excerpt(body, 120),
      brief: data.brief !== 'false',
      order: Number(data.order || 0) || 0,
      tags: data.tags || '',
      sourceKey: path.posix.join(subdir.replace(/\\/g, '/'), name),
      fileName: name,
      sourceFile: file,
      body: stripLeadingHeading(body, title),
      pageUrl: 'fragments/' + slug + '.html',
      rawUrl: 'fragments/' + slug + '.md',
    })
  }
  fragments.sort((a, b) =>
    dateValue(b.date) - dateValue(a.date) ||
    a.order - b.order ||
    a.title.localeCompare(b.title, 'zh-CN'))
  return fragments
}

function fragmentSourceInfo(fragment, { conversations, legacy, articles }) {
  if (!fragment.source) return null
  if (fragment.source.startsWith('article:')) {
    const slug = fragment.source.slice('article:'.length)
    const item = articles.find(article => article.slug === slug)
    if (!item) return null
    return {
      label: fragment.sourceLabel || item.title,
      rawHref: item.source,
      href: item.pageUrl,
      message: fragment.message,
    }
  }
  const conversation = conversations.find(item => item.slug === fragment.source)
  if (conversation) {
    return {
      label: fragment.sourceLabel || conversation.title,
      rawHref: path.posix.join('content', 'conversations', conversation.slug + '.md'),
      href: conversation.pageUrl,
      message: fragment.message,
    }
  }
  const legacyItem = legacy.find(item => item.slug === fragment.source)
  if (legacyItem) {
    return {
      label: fragment.sourceLabel || legacyItem.title,
      rawHref: legacyItem.source,
      href: legacyItem.pageUrl,
      message: fragment.message,
    }
  }
  return {
    label: fragment.sourceLabel || fragment.source,
    rawHref: '',
    href: '',
    message: fragment.message,
  }
}

function buildBrief({ fragments, config, conversations, legacy, articles }) {
  const briefConfig = config.fragments?.brief || {}
  const title = briefConfig.title || '当前工作简报'
  const defaultSections = [
    { title: '我在做什么', kinds: ['当前'], full: true },
    { title: '已经定下', kinds: ['决定'] },
    { title: '建议与反馈', kinds: ['建议', '反馈'] },
    { title: '还没解决的问题', kinds: ['问题'] },
    { title: '下一步', kinds: ['计划'] },
  ]
  const sections = Array.isArray(briefConfig.sections) && briefConfig.sections.length
    ? briefConfig.sections
    : defaultSections
  const excludedStatuses = new Set(['已放弃', '已否决', '已解决', '作废', '不再推进'])
  const sorted = [...fragments].sort((a, b) =>
    dateValue(b.date) - dateValue(a.date) || a.order - b.order)
  const lastUpdated = sorted.length ? sorted[0].date : formatDate(new Date().toISOString())
  const lines = [
    '# ' + title,
    '',
    '> 由 `content/fragments/` 自动汇总，最后更新：' + lastUpdated + '。',
    '> 新对话先读这一页；需要细节时再打开片段或来源对话。',
    '',
  ]
  let count = 0

  for (const section of sections) {
    const kinds = Array.isArray(section.kinds) ? section.kinds : []
    const items = sorted.filter(fragment =>
      fragment.brief && kinds.includes(fragment.kind) && !excludedStatuses.has(fragment.status))
    if (!items.length) continue
    lines.push('## ' + section.title, '')
    for (const fragment of items) {
      count++
      const source = fragmentSourceInfo(fragment, { conversations, legacy, articles })
      const links = ['[片段](content/fragments/' + fragment.fileName + ')']
      if (source?.rawHref) {
        links.push('[来源](' + source.rawHref + (source.message ? '#' + source.message : '') + ')')
      }
      if (section.full) {
        lines.push(fragment.body.trim(), '')
        lines.push(links.join(' · '), '')
      } else {
        const meta = [fragment.by, fragment.status].filter(Boolean)
        lines.push('- **' + fragment.title + '**' +
          (meta.length ? '（' + meta.join(' · ') + '）' : '') +
          '：' + fragment.summary + ' ' + links.join(' · '))
      }
    }
    lines.push('')
  }

  if (!count) {
    lines.push('还没有工作片段。把片段 Markdown 放进 `content/fragments/`，再运行 `node blog.cjs build`。', '')
  }
  lines.push('---', '')
  lines.push('*工作片段是原始对话和成文之间的中间层。修改 `content/fragments/` 后运行 `node blog.cjs build` 重新生成本页。*')
  lines.push('')
  return { title, markdown: lines.join('\n'), updated: lastUpdated }
}

// ---- links ------------------------------------------------------------------

function createLinkContext({ root, config, articles, legacy, notes, essays, fragments, outputDir }) {
  const urlBySource = Object.create(null)
  const sourceViewers = Object.create(null)
  const rawCollector = new Set()
  const unresolved = []
  const add = (source, url) => {
    urlBySource[source] = url
    if (/\.md$/i.test(source)) urlBySource[source.replace(/\.md$/i, '.html')] = url
  }
  for (const item of articles) add(item.source, item.pageUrl)
  for (const item of legacy) {
    add(item.source, item.pageUrl)
    sourceViewers[item.source] = item.sourceUrl
  }
  for (const item of notes) add(item.source, item.pageUrl)
  for (const item of essays) add(item.source, item.pageUrl)
  for (const item of fragments) add(item.sourceKey, item.pageUrl)
  urlBySource['阅读.html'] = 'notes/index.html'
  urlBySource['conversations/'] = 'conversations/index.html'
  urlBySource['articles/'] = 'articles/index.html'
  urlBySource['essays/'] = 'essays/index.html'
  if (notes.length) {
    urlBySource['notes/'] = 'notes/index.html'
    urlBySource['notes'] = 'notes/index.html'
  }
  urlBySource['content/fragments/'] = 'fragments/index.html'
  urlBySource['fragments/'] = 'fragments/index.html'
  const briefFile = config.fragments?.brief?.file || '工作简报.md'
  urlBySource[briefFile] = 'fragments/brief.html'
  urlBySource[briefFile.replace(/\.md$/i, '.html')] = 'fragments/brief.html'

  const workspace = path.resolve(root).replace(/\\/g, '/').replace(/\/$/, '')
  const workspaceLower = workspace.toLowerCase()
  const workspaceNoDrive = workspace.replace(/^[A-Za-z]:/, '')
  const compactAliases = [...new Set([
    workspace.replace(/[\\/]/g, ''),
    workspace[0] + workspaceNoDrive.replace(/[\\/]/g, ''),
  ])].filter(Boolean)

  function resolveLink(href, kind, { currentSource = 'README.md', base = '' } = {}) {
    let raw = String(href || '').trim()
    if (!raw) return '#'
    if (raw.startsWith('#')) return raw
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) return raw
    if (raw.startsWith('//')) return raw

    let value = raw.replace(/\\/g, '/')
    if (value.startsWith('/') && /^[A-Za-z]:\//.test(value.slice(1))) value = value.slice(1)
    let absolute = false
    if (/^[A-Za-z]:\//.test(value)) {
      const lower = value.toLowerCase()
      if (lower === workspaceLower) {
        value = ''
        absolute = true
      } else if (lower.startsWith(workspaceLower + '/')) {
        value = value.slice(workspace.length + 1)
        absolute = true
      } else {
        return raw
      }
    } else {
      const lower = value.toLowerCase()
      const compact = compactAliases.find(alias => lower.startsWith(alias.toLowerCase()))
      if (compact) {
        value = value.slice(compact.length).replace(/^\/+/, '')
        absolute = true
      }
    }

    let hash = ''
    const hashAt = value.indexOf('#')
    if (hashAt >= 0) {
      hash = value.slice(hashAt)
      value = value.slice(0, hashAt)
    }
    const queryAt = value.indexOf('?')
    if (queryAt >= 0) value = value.slice(0, queryAt)
    try {
      if (/%[0-9a-f]{2}/i.test(value)) value = decodeURIComponent(value)
    } catch {
      // Keep the raw value if it is not valid percent-encoding.
    }

    let target
    if (absolute) target = value
    else if (value.startsWith('/')) target = value.slice(1)
    else target = path.posix.normalize(path.posix.join(path.posix.dirname(currentSource || 'README.md'), value || '.'))
    if (target.startsWith('./')) target = target.slice(2)
    if (target === '.') target = ''

    if (target === '阅读.html') return base + 'notes/index.html' + hash
    const page = urlBySource[target]
    if (page) {
      if (kind !== 'image' && hash && /^#L\d+/.test(hash) && sourceViewers[target]) {
        return base + sourceViewers[target] + hash
      }
      return base + page + hash
    }

    const safeTarget = target.replace(/^\/+/, '')
    if (safeTarget && !safeTarget.startsWith('../') && !path.isAbsolute(safeTarget)) {
      const sourceFile = path.join(root, safeTarget)
      if (fs.existsSync(sourceFile) && fs.statSync(sourceFile).isFile()) {
        rawCollector.add(safeTarget)
        return base + 'source/' + safeTarget + hash
      }
    }
    unresolved.push({
      currentSource,
      base,
      href: raw,
      target: target || raw,
    })
    return null
  }

  function renderOptions(currentSource, base, allowDetails = true, headingOffset = 0) {
    return {
      allowDetails,
      headingOffset,
      resolveHref: (href, kind) => resolveLink(href, kind, { currentSource, base }),
    }
  }

  return {
    urlBySource,
    sourceViewers,
    rawCollector,
    unresolved,
    resolveLink,
    renderOptions,
    outputDir,
  }
}

// ---- HTML fragments ---------------------------------------------------------

function badge(text, extra = '') {
  return '<span class="badge' + (extra ? ' ' + extra : '') + '">' + h(text) + '</span>'
}

function sourceBadge(value, sourceKey) {
  const cls = 'badge-source' + (sourceKey ? ' badge-' + String(sourceKey).replace(/[^a-z0-9_-]/gi, '') : '')
  return badge(value, cls)
}

function layout({ root, config, base, title, description, section, body }) {
  const site = config.site || {}
  const pageTitle = title && title !== site.title ? title + ' · ' + site.title : site.title
  const descriptionText = description || site.description || ''
  const items = [
    ['home', '首页', 'index.html'],
    ['conversations', '对话', 'conversations/index.html'],
    ['fragments', '片段', 'fragments/index.html'],
    ['articles', '文章', 'articles/index.html'],
    ['essays', '短文', 'essays/index.html'],
    ['notes', '笔记', 'notes/index.html'],
  ]
  const nav = items.map(([key, label, href]) => {
    const active = section === key
    const attributes = active ? ' class="active" aria-current="page"' : ''
    return '<a href="' + base + href + '"' + attributes + '>' + label + '</a>'
  }).join('')
  const brandHref = base || './'
  const hasUsage = (config.articles || []).some(article => article.slug === 'ai-usage-notes')
  const hasResearch = (config.articles || []).some(article => article.slug === 'research-index')
  const footerLinks = [
    '<a href="' + base + 'fragments/brief.html">工作简报</a>',
    hasResearch ? '<a href="' + base + 'articles/research-index.html">研究目录</a>' : '',
    hasUsage ? '<a href="' + base + 'articles/ai-usage-notes.html">AI 使用说明</a>' : '',
    '<a href="' + base + 'notes/index.html">研究笔记</a>',
  ].filter(Boolean).join(' · ')

  return '<!doctype html>\n' +
    '<html lang="zh-CN">\n<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>' + h(pageTitle) + '</title>\n' +
    '<meta name="description" content="' + h(descriptionText) + '">\n' +
    '<meta name="theme-color" content="#fbf8f1">\n' +
    '<link rel="icon" href="' + base + 'assets/favicon.svg" type="image/svg+xml">\n' +
    '<link rel="stylesheet" href="' + base + 'assets/site.css">\n' +
    '</head>\n' +
    '<body class="section-' + h(section || 'plain') + '">\n' +
    '<a class="skip-link" href="#main">跳到正文</a>\n' +
    '<header class="site-header">\n' +
    '  <div class="header-inner">\n' +
    '    <a class="brand" href="' + brandHref + '">' + h(site.title || '我的博客') + '</a>\n' +
    '    <nav class="nav" aria-label="主导航">' + nav + '</nav>\n' +
    '  </div>\n' +
    '</header>\n' +
    '<main id="main">\n' + body + '\n</main>\n' +
    '<footer class="site-footer">\n' +
    '  <div class="footer-inner">\n' +
    '    <p>对话与文章来自 ToI 工作区。对话仅保留提问与回答正文，旧版完整记录另存。</p>\n' +
    '    <p>' + footerLinks + '</p>\n' +
    '  </div>\n' +
    '</footer>\n' +
    '</body>\n</html>\n'
}

function pageHead({ kicker, title, lead, meta, actions, breadcrumb }) {
  return (breadcrumb ? '<nav class="breadcrumb" aria-label="面包屑">' + breadcrumb + '</nav>\n' : '') +
    '<header class="page-head">\n' +
    (kicker ? '  <p class="kicker">' + kicker + '</p>\n' : '') +
    '  <h1>' + title + '</h1>\n' +
    (lead ? '  <p class="lead">' + lead + '</p>\n' : '') +
    (meta ? '  <p class="meta-line">' + meta + '</p>\n' : '') +
    (actions ? '  <p class="head-actions">' + actions + '</p>\n' : '') +
    '</header>'
}

function conversationItem(item, base) {
  const generated = item.kind === 'generated'
  const href = base + item.pageUrl
  const day = generated ? formatDate(item.updatedAt || item.createdAt) : item.date
  const source = generated
    ? sourceBadge(item.source, item.sourceKey)
    : '<span class="badge badge-legacy">完整存档</span>'
  const metaParts = [source]
  if (generated) {
    metaParts.push('<span>' + item.userCount + ' 次提问</span>')
    metaParts.push('<span>' + item.messages.length + ' 条消息</span>')
    if (item.models?.length) metaParts.push('<span>' + h(item.models.join('、')) + '</span>')
  } else if (item.sourceLabel) {
    metaParts.push('<span>' + h(item.sourceLabel) + '</span>')
  }
  const summary = generated ? item.excerpt : item.summary
  return '<article class="list-row">\n' +
    '  <time class="list-date" datetime="' + h(generated ? (item.updatedAt || item.createdAt) : item.date) + '">' + h(day) + '</time>\n' +
    '  <div class="list-main">\n' +
    '    <h3><a href="' + href + '">' + h(item.title) + '</a></h3>\n' +
    '    <p class="list-meta">' + metaParts.join(' ') + '</p>\n' +
    (summary ? '    <p class="list-excerpt">' + h(summary) + '</p>\n' : '') +
    '  </div>\n' +
    '</article>'
}

function articleItem(item, base, showGroup = false) {
  const metaParts = []
  if (item.category) metaParts.push(badge(item.category, 'badge-rust'))
  if (showGroup && item.group) metaParts.push('<span>' + h(item.group) + '</span>')
  return '<article class="list-row">\n' +
    '  <time class="list-date" datetime="' + h(item.date) + '">' + h(item.date) + '</time>\n' +
    '  <div class="list-main">\n' +
    '    <h3><a href="' + base + item.pageUrl + '">' + h(item.title) + '</a></h3>\n' +
    (metaParts.length ? '    <p class="list-meta">' + metaParts.join(' ') + '</p>\n' : '') +
    (item.summary ? '    <p class="list-excerpt">' + h(item.summary) + '</p>\n' : '') +
    '  </div>\n' +
    '</article>'
}

function essayItem(item, base) {
  return '<article class="list-row">\n' +
    '  <time class="list-date" datetime="' + h(item.date) + '">' + h(item.date) + '</time>\n' +
    '  <div class="list-main">\n' +
    '    <h3><a href="' + base + item.pageUrl + '">' + h(item.title) + '</a></h3>\n' +
    (item.summary ? '    <p class="list-excerpt">' + h(item.summary) + '</p>\n' : '') +
    '  </div>\n' +
    '</article>'
}

function noteItem(item, base) {
  return '<article class="list-row">\n' +
    '  <span class="list-date note-number" aria-hidden="true">' + h(item.id) + '</span>\n' +
    '  <div class="list-main">\n' +
    '    <h3><a href="' + base + item.pageUrl + '">' + h(item.title) + '</a></h3>\n' +
    (item.meta ? '    <p class="list-meta"><span>' + h(item.meta) + '</span></p>\n' : '') +
    (item.summary ? '    <p class="list-excerpt">' + h(item.summary) + '</p>\n' : '') +
    '  </div>\n' +
    '</article>'
}

function fragmentItem(item, base, source) {
  const meta = []
  meta.push(badge(item.kind || '片段', 'badge-rust'))
  if (item.status) meta.push(badge(item.status, 'badge-legacy'))
  if (item.by) meta.push('<span>' + h(item.by) + '</span>')
  if (source?.label) {
    meta.push('<span>来源：' + (source.href
      ? '<a href="' + base + source.href + (source.message ? '#' + source.message : '') + '">' +
        h(source.label) + (source.message ? ' · ' + h(anchorLabel(source.message)) : '') + '</a>'
      : h(source.label)) + '</span>')
  }
  return '<article class="list-row">\n' +
    '  <time class="list-date" datetime="' + h(item.date) + '">' + h(item.date) + '</time>\n' +
    '  <div class="list-main">\n' +
    '    <h3><a href="' + base + item.pageUrl + '">' + h(item.title) + '</a></h3>\n' +
    '    <p class="list-meta">' + meta.join(' ') + '</p>\n' +
    (item.summary ? '    <p class="list-excerpt">' + h(item.summary) + '</p>\n' : '') +
    '  </div>\n' +
    '</article>'
}

function briefBanner({ base, title, summary, label }) {
  return '<aside class="brief-banner" aria-labelledby="brief-banner-title">\n' +
    '  <div>\n' +
    '    <p class="kicker">' + h(label || '当前工作简报') + '</p>\n' +
    '    <h3 id="brief-banner-title"><a href="' + base + 'fragments/brief.html">' + h(title) + '</a></h3>\n' +
    (summary ? '    <p>' + h(summary) + '</p>\n' : '') +
    '  </div>\n' +
    '  <a class="brief-action" href="' + base + 'fragments/brief.html">打开简报 <span aria-hidden="true">→</span></a>\n' +
    '</aside>'
}

// ---- pages ------------------------------------------------------------------

function buildSite({ root, config, log = console.log, check = true }) {
  const site = config.site || {}
  const outputRel = config.output || 'site'
  root = path.resolve(root)
  const outDir = path.resolve(root, outputRel)
  if (outDir === root || !outDir.startsWith(root + path.sep)) {
    throw new Error('输出目录必须位于工作区内部：' + outputRel)
  }

  const articles = loadArticles(root, config)
  const legacy = loadLegacy(root, config)
  const essays = loadEssays(root, config)
  const notes = loadNotes(root)
  const conversations = loadConversations(root, config)
  const fragments = loadFragments(root, config)
  const brief = buildBrief({ fragments, config, conversations, legacy, articles })
  const visibleArticles = articles.filter(item => !item.hidden)
  const linkContext = createLinkContext({
    root, config, articles, legacy, notes, essays, fragments, outputDir: outDir,
  })
  const fragmentsByMessage = new Map()
  for (const fragment of fragments) {
    if (!fragment.source || !fragment.message) continue
    const key = fragment.source + '#' + fragment.message
    if (!fragmentsByMessage.has(key)) fragmentsByMessage.set(key, [])
    fragmentsByMessage.get(key).push(fragment)
  }

  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true })
  fs.copyFileSync(path.join(__dirname, 'site.css'), path.join(outDir, 'assets', 'site.css'))
  fs.copyFileSync(path.join(__dirname, 'favicon.svg'), path.join(outDir, 'assets', 'favicon.svg'))

  const rendered = []
  const write = (relative, content) => {
    const file = path.join(outDir, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    rendered.push(relative)
  }
  const copyRaw = (sourceFile, relative) => {
    const file = path.join(outDir, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.copyFileSync(sourceFile, file)
  }
  const render = (markdown, currentSource, base, allowDetails = true, headingOffset = 0) =>
    renderMarkdown(markdown, linkContext.renderOptions(currentSource, base, allowDetails, headingOffset))
  const inline = (markdown, currentSource, base) =>
    renderInlineMarkdown(markdown, linkContext.renderOptions(currentSource, base, false, 0))

  const siteDescription = site.description || ''
  const base = ''

  // Home page ---------------------------------------------------------------
  const homeConversations = (conversations.length ? conversations : legacy).slice(0, 5)
  const mainArticles = articles.filter(item => !item.hidden && item.group === '主文').slice(0, 5)
  const homeEssayItems = essays.slice(0, 3)
  const currentFragment = fragments.find(item => item.kind === '当前')
  const homeFragments = fragments.filter(item => item.kind !== '当前').slice(0, 4)
  const homeArticleNote = linkContext.urlBySource['AI使用说明.md']
    ? '关于 AI 参与写作的方式与我的评价，见 <a href="articles/ai-usage-notes.html">AI 使用说明</a>。'
    : ''
  const conversationNote = conversations.length
    ? '由 DeepSeek Harness 与 Codex 的 ToI 工作区会话自动导出，只保留提问与回答正文。早期手动保存的长对话另见存档。'
    : '早期手动保存的长对话，保留原有的工具调用与行号。'

  let homeBody = '<section class="hero">\n' +
    '  <div class="wrap">\n' +
    '    <p class="kicker">TOI · 个人博客</p>\n' +
    '    <h1>' + h(site.title || '我的博客') + '</h1>\n' +
    '    <p class="lead">' + h(site.intro || site.description || '') + '</p>\n' +
    '    <p class="hero-meta">' + (conversations.length + legacy.length) + ' 段对话 · ' +
       fragments.length + ' 个片段 · ' + visibleArticles.length + ' 篇文章 · ' + essays.length + ' 篇短文</p>\n' +
    '  </div>\n</section>\n' +
    '<div class="wrap">\n'

  homeBody += '<section class="home-section" aria-labelledby="home-dialogues">\n' +
    '  <div class="section-head">\n' +
    '    <div class="section-title"><span class="section-index">01</span><h2 id="home-dialogues">对话</h2></div>\n' +
    '    <a class="section-link" href="conversations/index.html">全部 ' + (conversations.length + legacy.length) +
       ' 段 <span aria-hidden="true">→</span></a>\n' +
    '  </div>\n' +
    '  <p class="section-note">' + conversationNote + '</p>\n' +
    '  <div class="feature-card">\n' +
    (homeConversations.length
      ? homeConversations.map(item => conversationItem(item, base)).join('\n')
      : '<p class="empty">还没有导出的对话。</p>') +
    '\n  </div>\n</section>\n'

  homeBody += '<section class="home-section" aria-labelledby="home-fragments">\n' +
    '  <div class="section-head">\n' +
    '    <div class="section-title"><span class="section-index">02</span><h2 id="home-fragments">片段</h2></div>\n' +
    '    <a class="section-link" href="fragments/index.html">全部 ' + fragments.length +
       ' 个 <span aria-hidden="true">→</span></a>\n' +
    '  </div>\n' +
    '  <p class="section-note">原始对话和成文之间的中间层：建议、决定、未决问题与计划。新对话先读当前工作简报。</p>\n' +
    briefBanner({
      base,
      title: brief.title,
      summary: currentFragment?.summary || config.fragments?.description || '',
      label: '中间层',
    }) + '\n' +
    '  <div class="list-card">\n' +
    (homeFragments.length
      ? homeFragments.map(item => fragmentItem(item, base, fragmentSourceInfo(item, { conversations, legacy, articles }))).join('\n')
      : '<p class="empty">还没有更多片段。</p>') +
    '\n  </div>\n</section>\n'

  homeBody += '<section class="home-section" aria-labelledby="home-articles">\n' +
    '  <div class="section-head">\n' +
    '    <div class="section-title"><span class="section-index">03</span><h2 id="home-articles">文章</h2></div>\n' +
    '    <a class="section-link" href="articles/index.html">全部 ' + visibleArticles.length +
       ' 篇 <span aria-hidden="true">→</span></a>\n' +
    '  </div>\n' +
    '  <p class="section-note">由我提出问题、交给 AI 起草，再经我阅读和修订的文字。' + homeArticleNote + '</p>\n' +
    '  <div class="list-card">\n' +
    (mainArticles.length
      ? mainArticles.map(item => articleItem(item, base)).join('\n')
      : '<p class="empty">还没有文章。</p>') +
    '\n  </div>\n</section>\n'

  homeBody += '<section class="home-section" aria-labelledby="home-essays">\n' +
    '  <div class="section-head">\n' +
    '    <div class="section-title"><span class="section-index">04</span><h2 id="home-essays">短文</h2></div>\n' +
    '    <a class="section-link" href="essays/index.html">全部 ' + essays.length +
       ' 篇 <span aria-hidden="true">→</span></a>\n' +
    '  </div>\n' +
    '  <p class="section-note">不经过 AI 起草的文字。</p>\n' +
    '  <div class="list-card">\n' +
    (homeEssayItems.length
      ? homeEssayItems.map(item => essayItem(item, base)).join('\n')
      : '<p class="empty">这里暂时还没有短文。</p>') +
    '\n  </div>\n</section>\n'

  if (notes.length) {
    homeBody += '<aside class="home-aside" aria-labelledby="home-notes">\n' +
      '  <div>\n' +
      '    <p class="kicker">另附</p>\n' +
      '    <h2 id="home-notes">研究笔记</h2>\n' +
      '    <p>' + notes.length + ' 张按主题整理的研究卡片，以及一份持续更新的研究目录与维护记录。</p>\n' +
      '  </div>\n' +
      '  <div class="aside-links">\n' +
      '    <a href="notes/index.html">研究笔记</a>\n' +
      '    <a href="articles/research-index.html">研究目录</a>\n' +
      '    <a href="articles/maintenance.html">维护方法</a>\n' +
      '  </div>\n' +
      '</aside>\n'
  }
  homeBody += '</div>\n'
  write('index.html', layout({ root, config, base: '', title: '', description: siteDescription, section: 'home', body: homeBody }))

  // Conversations index ------------------------------------------------------
  let convBody = '<div class="wrap">\n' +
    pageHead({
      kicker: '对话',
      title: '我和 AI 的对话',
      lead: '这里保留原始的提问与回答。自动导出的对话来自 DeepSeek Harness 与 Codex 的 ToI 工作区；早期手动保存的完整记录单列在下方。',
      meta: conversations.length + ' 段自动导出 · ' + legacy.length + ' 份早期存档',
    }) + '\n' +
    '<div class="page-content">\n' +
    '<section aria-labelledby="auto-dialogues">\n' +
    '  <div class="section-head"><div class="section-title"><span class="section-index">A</span><h2 id="auto-dialogues">自动导出</h2></div></div>\n' +
    '  <p class="section-note">仅保留提问与回答正文，省略系统提示、工具调用和运行日志。日期为最近一次消息的时间。</p>\n' +
    '  <div class="list-card">\n' +
    (conversations.length
      ? conversations.map(item => conversationItem(item, '../')).join('\n')
      : '<p class="empty">还没有自动导出的对话。在工作区运行 <code>node blog.cjs sync</code> 后重新构建。</p>') +
    '\n  </div>\n' +
    '</section>\n' +
    (legacy.length
      ? '<section class="legacy-section" aria-labelledby="legacy-dialogues">\n' +
        '  <div class="section-head"><div class="section-title"><span class="section-index">B</span><h2 id="legacy-dialogues">早期长对话存档</h2></div></div>\n' +
        '  <p class="section-note">以下为早期手动保存的完整 Markdown 记录，保留原有工具调用、行号与 Markdown 源；与上方自动导出的内容可能重合。</p>\n' +
        '  <div class="list-card">\n' +
        legacy.map(item => conversationItem(item, '../')).join('\n') + '\n  </div>\n' +
        '</section>\n'
      : '') +
    '</div>\n</div>\n'
  write('conversations/index.html', layout({
    root, config, base: '../', title: '对话', description: '我与 AI 的对话。',
    section: 'conversations', body: convBody,
  }))

  // Generated conversation pages --------------------------------------------
  for (const item of conversations) {
    const basePath = '../'
    const userCount = item.userCount
    const meta = [
      formatDate(item.createdAt),
      userCount + ' 次提问',
      item.messages.length + ' 条消息',
      item.models?.length ? '模型 ' + item.models.join('、') : '',
    ].filter(Boolean).join(' · ')
    const transcript = item.messages.map((message, index) => {
      const isUser = message.role === 'user'
      const roleClass = isUser ? 'msg-user' : 'msg-assistant' + (message.phase === 'commentary' ? ' msg-process' : '')
      const who = isUser ? '我' : 'AI'
      const process = !isUser && message.phase === 'commentary' ? ' ' + badge('过程', 'badge-soft') : ''
      const model = !isUser && message.model ? ' <span class="msg-model">' + h(message.model) + '</span>' : ''
      const time = message.time ? '<time datetime="' + h(message.time) + '">' + h(formatDateTime(message.time)) + '</time>' : ''
      const refs = fragmentsByMessage.get(item.slug + '#m' + (index + 1)) || []
      const fragmentLinks = refs.map(fragment =>
        '<a class="msg-fragment" href="../' + h(fragment.pageUrl) + '" title="' + h(fragment.title) + '">片段</a>').join(' ')
      const context = isUser && message.question
        ? '<div class="msg-context"><span class="msg-context-label">回答 AI 的追问</span>' +
          render(message.question, 'README.md', basePath, false, 2) + '</div>\n'
        : ''
      return '<article class="msg ' + roleClass + '" id="m' + (index + 1) + '">\n' +
        '  <header class="msg-head"><span class="who">' + who + '</span>' + process + model + time +
        (fragmentLinks ? ' ' + fragmentLinks : '') + '</header>\n' +
        (context ? '  ' + context : '') +
        '  <div class="msg-body prose">' + render(message.text, 'README.md', basePath, false, 2) + '</div>\n' +
        '</article>'
    }).join('\n')
    const body = '<div class="wrap reading">\n' +
      pageHead({
        kicker: '对话 · ' + h(item.source),
        title: h(item.title),
        meta,
        actions: '<a href="' + h(item.slug) + '.md">Markdown 原稿</a> · <a href="../conversations/index.html">返回对话列表</a>',
        breadcrumb: '<a href="../conversations/index.html">对话</a> <span aria-hidden="true">/</span> <span>' + h(item.source) + '</span>',
      }) + '\n' +
      '<div class="transcript" aria-label="对话正文">\n' + transcript + '\n</div>\n' +
      '<footer class="chat-footer">\n' +
      '  <p>此对话由本地会话记录自动导出，仅含提问与回答正文；工具调用、系统提示和运行日志被省略。</p>\n' +
      '  <p><a href="../conversations/index.html">← 返回对话列表</a></p>\n' +
      '</footer>\n' +
      '</div>\n'
    write(item.pageUrl, layout({
      root, config, base: '../', title: item.title, description: item.excerpt || item.title,
      section: 'conversations', body,
    }))
    copyRaw(item.rawFile, item.pageUrl.replace(/\.html$/, '.md'))
  }

  // Legacy conversation pages + line-addressed source pages -----------------
  for (const item of legacy) {
    const body = '<div class="wrap reading">\n' +
      pageHead({
        kicker: '对话存档 · ' + h(item.sourceLabel || item.source),
        title: h(item.title),
        lead: item.summary ? h(item.summary) : '',
        meta: [item.date, item.sourceLabel].filter(Boolean).map(h).join(' · '),
        actions: '<a href="' + h(item.slug) + '.md">Markdown 原稿</a> · ' +
          '<a href="../' + h(item.sourceUrl) + '">逐行原文</a> · <a href="../conversations/index.html">返回对话列表</a>',
        breadcrumb: '<a href="../conversations/index.html">对话</a> <span aria-hidden="true">/</span> <span>早期存档</span>',
      }) + '\n' +
      '<div class="page-content prose legacy-doc">\n' +
      render(stripLeadingHeading(item.raw, item.title), item.source, '../', true, 1) + '\n' +
      '</div>\n' +
      '<footer class="chat-footer">\n' +
      '  <p>这是早期手动保存的完整记录，保留原有工具调用、Markdown 源与行号；与新版自动导出的内容可能重合。</p>\n' +
      '  <p><a href="../conversations/index.html">← 返回对话列表</a></p>\n' +
      '</footer>\n' +
      '</div>\n'
    write(item.pageUrl, layout({
      root, config, base: '../', title: item.title, description: item.summary || item.title,
      section: 'conversations', body,
    }))
    copyRaw(item.sourceFile, item.rawUrl)

    const lines = sourceLines(item.raw)
    const sourceBody = '<div class="wrap reading">\n' +
      pageHead({
        kicker: '逐行原文',
        title: h(item.source) + ' 逐行原文',
        lead: '这是旧版对话的 Markdown 原始文件。行号与原文保持一致，笔记和文章中的 <code>#L</code> 引用会定位到这里。',
        meta: lines.length + ' 行 · ' + h(item.date),
        actions: '<a href="../' + h(item.pageUrl) + '">阅读版</a> · ' +
          '<a href="../' + h(item.rawUrl) + '">Markdown 原稿</a> · <a href="../conversations/index.html">返回对话列表</a>',
        breadcrumb: '<a href="../conversations/index.html">对话</a> <span aria-hidden="true">/</span> <span>逐行原文</span>',
      }) + '\n' +
      '<div class="source-box" role="region" aria-label="' + h(item.source) + ' 逐行原文">\n' +
      lines.map((line, index) => {
        const number = index + 1
        return '<span class="source-line" id="L' + number + '"><a class="line-no" href="#L' + number + '">' +
          number + '</a><span class="line-text">' + (line ? h(line) : ' ') + '</span></span>'
      }).join('\n') +
      '\n</div>\n' +
      '</div>\n'
    write(item.sourceUrl, layout({
      root, config, base: '../', title: item.source + ' 逐行原文', description: item.title,
      section: 'conversations', body: sourceBody,
    }))
  }

  // Fragments index, brief, and fragment pages ------------------------------
  const fragmentTitle = config.fragments?.title || '工作片段'
  const fragmentDescription = config.fragments?.description ||
    '原始对话和成文之间的中间层：建议、决定、未决问题与计划。'
  const fragmentIndexBody = '<div class="wrap">\n' +
    pageHead({
      kicker: '中间层',
      title: h(fragmentTitle),
      lead: h(fragmentDescription),
      meta: fragments.length + ' 个片段 · 最后更新 ' + h(brief.updated),
      actions: '<a href="brief.html">当前工作简报</a> · <a href="../conversations/index.html">原始对话</a>',
    }) + '\n' +
    '<div class="page-content">\n' +
    briefBanner({
      base: '../',
      title: brief.title,
      summary: currentFragment?.summary || fragmentDescription,
      label: '先读',
    }) + '\n' +
    '<div class="list-card">\n' +
    (fragments.length
      ? fragments.map(item => fragmentItem(item, '../', fragmentSourceInfo(item, { conversations, legacy, articles }))).join('\n')
      : '<p class="empty">还没有工作片段。把片段 Markdown 放进 <code>content/fragments/</code>，再运行 <code>node blog.cjs build</code>。</p>') +
    '\n  </div>\n</div>\n</div>\n'
  write('fragments/index.html', layout({
    root, config, base: '../', title: fragmentTitle, description: fragmentDescription,
    section: 'fragments', body: fragmentIndexBody,
  }))

  const briefBody = '<div class="wrap reading">\n' +
    pageHead({
      kicker: '中间层 · 自动汇总',
      title: h(brief.title),
      lead: '由工作片段自动汇总的当前上下文。新对话先读这一页；需要细节时再打开片段或来源对话。',
      meta: '最后更新 ' + h(brief.updated) + ' · ' + fragments.length + ' 个片段',
      actions: '<a href="brief.md">Markdown 原稿</a> · <a href="index.html">全部片段</a>',
      breadcrumb: '<a href="index.html">片段</a> <span aria-hidden="true">/</span> <span>当前工作简报</span>',
    }) + '\n' +
    '<div class="page-content prose">\n' +
    render(stripLeadingHeading(brief.markdown, brief.title), '工作简报.md', '../', true) + '\n' +
    '</div>\n' +
    '<footer class="chat-footer">\n' +
    '  <p>本页由 content/fragments/ 自动汇总；修改片段后运行 node blog.cjs build。</p>\n' +
    '  <p><a href="index.html">← 返回片段列表</a></p>\n' +
    '</footer>\n' +
    '</div>\n'
  write('fragments/brief.html', layout({
    root, config, base: '../', title: brief.title,
    description: '由工作片段自动汇总的当前上下文。',
    section: 'fragments', body: briefBody,
  }))
  fs.writeFileSync(path.join(outDir, 'fragments', 'brief.md'), brief.markdown)

  for (const item of fragments) {
    const source = fragmentSourceInfo(item, { conversations, legacy, articles })
    const sourceLink = source?.href
      ? '<a href="../' + h(source.href) + (source.message ? '#' + h(source.message) : '') + '">' +
        h(source.label) + (source.message ? ' · ' + h(anchorLabel(source.message)) : '') + '</a>'
      : (source?.label ? h(source.label) : '')
    const meta = [item.date, item.by, item.status].filter(Boolean).map(h).join(' · ')
    const body = '<div class="wrap reading">\n' +
      pageHead({
        kicker: '工作片段 · ' + h(item.kind || '其他'),
        title: h(item.title),
        lead: item.summary ? h(item.summary) : '',
        meta,
        actions: '<a href="' + h(item.slug) + '.md">Markdown 原稿</a>' +
          (sourceLink ? ' · 来源：' + sourceLink : '') +
          ' · <a href="../fragments/index.html">返回片段列表</a>',
        breadcrumb: '<a href="../fragments/index.html">片段</a> <span aria-hidden="true">/</span> <span>' +
          h(item.kind || '其他') + '</span>',
      }) + '\n' +
      '<div class="page-content prose">\n' +
      render(item.body, item.sourceKey, '../', true) + '\n' +
      '</div>\n' +
      '<footer class="chat-footer">\n' +
      '  <p>这是从原始对话中整理出的工作片段，不是成文。</p>\n' +
      '  <p><a href="../fragments/index.html">← 返回片段列表</a></p>\n' +
      '</footer>\n' +
      '</div>\n'
    write(item.pageUrl, layout({
      root, config, base: '../', title: item.title, description: item.summary || item.title,
      section: 'fragments', body,
    }))
    copyRaw(item.sourceFile, item.rawUrl)
  }

  // Articles index -----------------------------------------------------------
  const groups = []
  for (const definition of config.articleGroups || []) {
    groups.push({ name: definition.name, description: definition.description, items: [] })
  }
  for (const item of visibleArticles) {
    const name = item.group || '其他'
    let group = groups.find(entry => entry.name === name)
    if (!group) {
      group = { name, description: '', items: [] }
      groups.push(group)
    }
    group.items.push(item)
  }
  let articlesBody = '<div class="wrap">\n' +
    pageHead({
      kicker: '文章',
      title: '我指挥 AI 写成的文章',
      lead: '由我提出问题和判断，交给 AI 起草成文，再经我阅读、批评和修订。主文之后附有 AI 使用说明、任务、反馈、讨论与修订记录。',
      meta: visibleArticles.length + ' 篇',
      actions: linkContext.urlBySource['AI使用说明.md']
        ? '<a href="../articles/ai-usage-notes.html">先读 AI 使用说明</a>'
        : '',
    }) + '\n<div class="page-content">\n'
  for (const group of groups) {
    if (!group.items.length) continue
    articlesBody += '<section class="group" aria-label="' + h(group.name) + '">\n' +
      '  <h2 class="group-title">' + h(group.name) + '</h2>\n' +
      (group.description ? '  <p class="group-note">' + h(group.description) + '</p>\n' : '') +
      '  <div class="list-card">\n' +
      group.items.map(item => articleItem(item, '../')).join('\n') + '\n  </div>\n' +
      '</section>\n'
  }
  articlesBody += '</div>\n</div>\n'
  write('articles/index.html', layout({
    root, config, base: '../', title: '文章', description: '我指挥 AI 写成的文章。',
    section: 'articles', body: articlesBody,
  }))

  // Article / document pages ------------------------------------------------
  for (const item of articles) {
    const body = '<div class="wrap reading">\n' +
      pageHead({
        kicker: item.hidden ? h(item.category || '研究笔记') : '文章' + (item.category ? ' · ' + h(item.category) : ''),
        title: h(item.title),
        lead: item.summary ? h(item.summary) : '',
        meta: [item.date, item.group].filter(Boolean).map(h).join(' · '),
        actions: '<a href="' + h(item.slug) + '.md">Markdown 原稿</a> · <a href="../articles/index.html">返回文章列表</a>',
        breadcrumb: item.hidden
          ? '<a href="../articles/index.html">文章</a> <span aria-hidden="true">/</span> <span>研究笔记</span>'
          : '<a href="../articles/index.html">文章</a> <span aria-hidden="true">/</span> <span>' + h(item.group || '文章') + '</span>',
      }) + '\n' +
      '<div class="page-content prose">\n' +
      render(stripLeadingHeading(item.raw, item.title), item.source, '../', true) + '\n' +
      '</div>\n' +
      '<footer class="chat-footer">\n' +
      '  <p><a href="../articles/index.html">← 返回文章列表</a></p>\n' +
      '</footer>\n' +
      '</div>\n'
    write(item.pageUrl, layout({
      root, config, base: '../', title: item.title, description: item.summary || item.title,
      section: item.hidden ? 'articles' : 'articles', body,
    }))
    copyRaw(item.sourceFile, item.rawUrl)
  }

  // Essays ------------------------------------------------------------------
  let essaysBody = '<div class="wrap">\n' +
    pageHead({
      kicker: '短文',
      title: h(config.essays?.title || '我自己写的短文'),
      lead: h(config.essays?.description || '不经过 AI 起草的文字。'),
      meta: essays.length + ' 篇',
    }) + '\n<div class="page-content">\n' +
    '<div class="list-card">\n' +
    (essays.length
      ? essays.map(item => essayItem(item, '../')).join('\n')
      : '<p class="empty">这里暂时还没有短文。把 Markdown 文件放进 <code>content/essays/</code>，再运行 <code>node blog.cjs build</code> 即可。</p>') +
    '\n</div>\n</div>\n</div>\n'
  write('essays/index.html', layout({
    root, config, base: '../', title: '短文', description: '我自己写的短文。',
    section: 'essays', body: essaysBody,
  }))

  for (const item of essays) {
    const body = '<div class="wrap reading">\n' +
      pageHead({
        kicker: '短文',
        title: h(item.title),
        lead: item.summary ? h(item.summary) : '',
        meta: item.date,
        actions: '<a href="' + h(item.slug) + '.md">Markdown 原稿</a> · <a href="../essays/index.html">返回短文列表</a>',
        breadcrumb: '<a href="../essays/index.html">短文</a> <span aria-hidden="true">/</span> <span>' + h(item.date.slice(0, 4)) + '</span>',
      }) + '\n' +
      '<div class="page-content prose">\n' +
      render(item.raw, item.source, '../', true) + '\n</div>\n' +
      '<footer class="chat-footer"><p><a href="../essays/index.html">← 返回短文列表</a></p></footer>\n' +
      '</div>\n'
    write(item.pageUrl, layout({
      root, config, base: '../', title: item.title, description: item.summary || item.title,
      section: 'essays', body,
    }))
    copyRaw(item.sourceFile, item.rawUrl)
  }

  // Notes -------------------------------------------------------------------
  if (notes.length) {
    const notesBody = '<div class="wrap">\n' +
      pageHead({
        kicker: '研究笔记',
        title: '研究卡片',
        lead: '按主题整理的研究卡片。每张卡片保留原文引句、出处行号、整理批注和关联卡片。',
        meta: notes.length + ' 张卡片',
        actions: linkContext.urlBySource['README.md']
          ? '<a href="../articles/research-index.html">打开研究目录</a> · <a href="../articles/ai-usage-notes.html">AI 使用说明</a>'
          : '',
      }) + '\n<div class="page-content">\n<div class="list-card">\n' +
      notes.map(item => noteItem(item, '../')).join('\n') +
      '\n</div>\n</div>\n</div>\n'
    write('notes/index.html', layout({
      root, config, base: '../', title: '研究笔记', description: '按主题整理的研究卡片。',
      section: 'notes', body: notesBody,
    }))

    for (const item of notes) {
      const body = '<div class="wrap reading">\n' +
        pageHead({
          kicker: '研究笔记',
          title: h(item.title),
          meta: item.meta ? h(item.meta) : '',
          actions: '<a href="' + h(item.id) + '.md">Markdown 原稿</a> · <a href="../notes/index.html">返回卡片列表</a>',
          breadcrumb: '<a href="../notes/index.html">研究笔记</a> <span aria-hidden="true">/</span> <span>' + h(item.id) + '</span>',
        }) + '\n' +
        '<div class="page-content prose">\n' +
        render(item.body, item.source, '../', true) + '\n</div>\n' +
        '<footer class="chat-footer"><p><a href="../notes/index.html">← 返回卡片列表</a></p></footer>\n' +
        '</div>\n'
      write(item.pageUrl, layout({
        root, config, base: '../', title: item.title, description: item.summary || item.title,
        section: 'notes', body,
      }))
      copyRaw(item.sourceFile, item.rawUrl)
    }
  }

  // Local files linked from Markdown that are not generated pages.
  for (const relative of linkContext.rawCollector) {
    const sourceFile = path.join(root, relative)
    if (!fs.existsSync(sourceFile)) continue
    const target = path.join(outDir, 'source', relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(sourceFile, target)
  }

  const brokenLinks = check ? checkSiteLinks(outDir) : []
  const unresolved = linkContext.unresolved
  if (unresolved.length) {
    const unique = new Map()
    for (const entry of unresolved) unique.set(entry.currentSource + ' -> ' + entry.href, entry)
    log('有 ' + unique.size + ' 个 Markdown 链接指向工作区里不存在的文件，已按纯文本渲染：')
    for (const entry of [...unique.values()].slice(0, 20)) {
      log('  ' + entry.currentSource + ' -> ' + entry.href)
    }
  }
  if (brokenLinks.length) {
    log('站内链接检查发现 ' + brokenLinks.length + ' 个问题：')
    for (const entry of brokenLinks.slice(0, 30)) {
      log('  ' + entry.page + ' -> ' + entry.href)
    }
    throw new Error('站内链接检查未通过')
  }
  const briefFile = path.resolve(root, config.fragments?.brief?.file || '工作简报.md')
  if (briefFile !== root && !briefFile.startsWith(root + path.sep)) {
    throw new Error('工作简报路径必须位于工作区内部')
  }
  if (!fs.existsSync(briefFile) || fs.readFileSync(briefFile, 'utf8') !== brief.markdown) {
    fs.writeFileSync(briefFile, brief.markdown)
  }
  log('已生成 ' + rendered.length + ' 个页面')
  log('对话 ' + conversations.length + ' 段（自动导出） + ' + legacy.length + ' 份旧版存档；片段 ' +
    fragments.length + ' 个；文章 ' + visibleArticles.length + ' 篇；短文 ' + essays.length +
    ' 篇；研究卡片 ' + notes.length + ' 张')
  log('站内链接检查通过；输出目录：' + path.relative(root, outDir))
  return { pages: rendered, conversations, legacy, fragments, brief, articles: visibleArticles, essays, notes }
}

function checkSiteLinks(siteDir) {
  const broken = []
  const files = []
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.html')) files.push(full)
    }
  }
  walk(siteDir)
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8')
    const re = /(?:href|src)="([^"]*)"/g
    let match
    while ((match = re.exec(html))) {
      let href = match[1].replaceAll('&amp;', '&')
      if (!href || href.startsWith('#')) continue
      if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(href)) continue
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) && !/^[A-Za-z]:[\\/]/.test(href)) continue
      let target = href.split('#')[0].split('?')[0]
      if (!target) continue
      try { target = decodeURIComponent(target) } catch {}
      const resolved = target.startsWith('/')
        ? path.join(siteDir, target)
        : path.resolve(path.dirname(file), target)
      if (!resolved.startsWith(siteDir + path.sep) && resolved !== siteDir) {
        broken.push({ page: path.relative(siteDir, file), href })
        continue
      }
      if (fs.existsSync(resolved)) {
        if (fs.statSync(resolved).isDirectory() && !fs.existsSync(path.join(resolved, 'index.html'))) {
          broken.push({ page: path.relative(siteDir, file), href })
        }
        continue
      }
      broken.push({ page: path.relative(siteDir, file), href })
    }
  }
  return broken
}

module.exports = {
  buildSite,
  checkSiteLinks,
  plainText,
  excerpt,
  parseFrontmatter,
}
