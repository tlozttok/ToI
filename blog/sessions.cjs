'use strict'

// Export conversations from the local DeepSeek Harness (DSH) and Codex
// session stores into content/conversations/{slug}.json plus a readable
// Markdown mirror. Only user and assistant text is included. System prompts,
// tool calls, tool results and runtime logs stay out of the exported text.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const TIME_ZONE = 'Asia/Shanghai'
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
})
const dateTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
})

function formatDate(value) {
  if (!value) return ''
  if (DATE_ONLY.test(String(value))) return String(value)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return dateFormatter.format(date).slice(0, 10)
}

function formatDateTime(value) {
  if (!value) return ''
  if (DATE_ONLY.test(String(value))) return String(value)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return dateTimeFormatter.format(date).slice(0, 16)
}

function toIso(value) {
  if (!value) return ''
  if (DATE_ONLY.test(String(value))) return String(value)
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString()
}

function pathKey(value) {
  return String(value || '')
    .replace(/\//g, '\\')
    .replace(/\\+/g, '\\')
    .replace(/\\$/, '')
    .toLowerCase()
}

function cleanTitle(value, max = 34) {
  const plain = String(value || '')
    .replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return '未命名对话'
  const sentence = plain.split(/[。！？!?]\s*/)[0].trim() || plain
  const characters = Array.from(sentence)
  return characters.length > max ? characters.slice(0, max).join('').trim() + '…' : sentence
}

function titleFromText(value) {
  return cleanTitle(value)
}

function blockText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(part => part && (part.type === 'text' || part.type === 'input_text'))
    .map(part => part.text || '')
    .filter(Boolean)
    .join('\n')
}

function stripReminderWrappers(value) {
  return String(value || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<system-reminder>[\s\S]*$/i, '')
}

function yamlString(value) {
  return JSON.stringify(String(value ?? ''))
}

// ---- DeepSeek Harness -------------------------------------------------------

function zstdFrameEnd(buffer, offset) {
  if (buffer.length - offset < 4 || buffer.readUInt32LE(offset) !== 0xFD2FB528) {
    throw new Error('不是 zstd 帧（offset ' + offset + '）')
  }
  let p = offset + 4
  if (p >= buffer.length) throw new Error('zstd 帧头被截断')
  const descriptor = buffer[p++]
  const contentSizeFlag = descriptor >> 6
  const singleSegment = (descriptor >> 5) & 1
  const hasChecksum = (descriptor >> 2) & 1
  const dictionaryIdFlag = descriptor & 3
  if (!singleSegment) p += 1
  p += [0, 1, 2, 4][dictionaryIdFlag]
  if (contentSizeFlag === 0) {
    if (singleSegment) p += 1
  } else {
    p += [0, 2, 4, 8][contentSizeFlag]
  }
  for (;;) {
    if (p + 3 > buffer.length) throw new Error('zstd 块头被截断')
    const header = buffer[p] | (buffer[p + 1] << 8) | (buffer[p + 2] << 16)
    p += 3
    const last = header & 1
    const type = (header >> 1) & 3
    const size = header >> 3
    if (type === 3) throw new Error('zstd 保留了未知块类型')
    p += type === 1 ? (size ? 1 : 0) : size
    if (p > buffer.length) throw new Error('zstd 块内容被截断')
    if (last) break
  }
  if (hasChecksum) p += 4
  if (p > buffer.length) throw new Error('zstd 校验和被截断')
  return p
}

function readDshRecords(file) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('需要 Node.js 22.15 或更新版本才能解压 DeepSeek Harness 会话')
  }
  const buffer = fs.readFileSync(file)
  const lines = []
  let offset = 0
  while (offset < buffer.length) {
    const end = zstdFrameEnd(buffer, offset)
    const text = zlib.zstdDecompressSync(buffer.subarray(offset, end)).toString('utf8')
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) lines.push(line)
    }
    offset = end
  }
  return lines.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (error) {
      throw new Error(path.basename(path.dirname(file)) + ' 的第 ' + (index + 1) + ' 行不是有效 JSON：' + error.message)
    }
  })
}

function findDshSessionFiles(dshHome) {
  const root = path.join(dshHome, 'sessions')
  if (!fs.existsSync(root)) return []
  const files = []
  const projectDirs = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
  for (const projectDir of projectDirs) {
    const projectPath = path.join(root, projectDir.name)
    const sessionDirs = fs.readdirSync(projectPath, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
    for (const sessionDir of sessionDirs) {
      const sessionPath = path.join(projectPath, sessionDir.name)
      for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
        const file = path.join(sessionPath, name)
        if (fs.existsSync(file)) {
          files.push({ file, name })
          break
        }
      }
    }
  }
  return files
}

function buildDshConversation(records, config) {
  const header = records.find(item => item.type === 'session')
  if (!header) return null
  const messages = []
  const seenIds = new Set()
  const models = []

  for (const item of records) {
    if (item.type === 'user/message') {
      if (item.data?.source?.kind !== 'user') continue
      const id = item.data?.id
      if (id && seenIds.has('user:' + id)) continue
      let text = stripReminderWrappers(blockText(item.data?.content)).trim()
      if (!text) continue
      if (id) seenIds.add('user:' + id)
      messages.push({
        role: 'user',
        time: new Date(item.time || header.createdAt).toISOString(),
        text,
      })
      continue
    }
    if (item.type === 'assistant/message') {
      const message = item.data?.message
      const id = message?.id
      if (id && seenIds.has('assistant:' + id)) continue
      const text = blockText(message?.content).trim()
      if (!text) continue
      if (id) seenIds.add('assistant:' + id)
      const entry = {
        role: 'assistant',
        time: new Date(item.time || header.createdAt).toISOString(),
        text,
      }
      const model = String(message?.source?.model || '').trim()
      if (model) {
        entry.model = model
        if (!models.includes(model)) models.push(model)
      }
      messages.push(entry)
    }
  }

  messages.sort((a, b) => new Date(a.time) - new Date(b.time))
  if (!messages.some(message => message.role === 'user') ||
      !messages.some(message => message.role === 'assistant')) return null

  const latestTitle = [...records].reverse().find(item => item.type === 'session/title' && item.data?.title)
  const override = config.conversationTitles?.[header.id]
  const title = override || cleanTitle(latestTitle?.data?.title) || titleFromText(messages[0].text)
  return {
    kind: 'generated',
    sourceKey: 'dsh',
    source: 'DeepSeek Harness',
    sessionId: header.id,
    slug: 'dsh-' + header.id.replace(/^session-/, '').slice(0, 8),
    title,
    createdAt: new Date(header.createdAt).toISOString(),
    updatedAt: messages[messages.length - 1].time,
    models,
    messages,
  }
}

// ---- Codex ------------------------------------------------------------------

function findCodexFiles(codexHome) {
  const roots = [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')]
  const files = []
  const walk = directory => {
    if (!fs.existsSync(directory)) return
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.jsonl') && entry.name.startsWith('rollout-')) files.push(full)
    }
  }
  for (const root of roots) walk(root)
  return files
}

function readCodexFile(file) {
  const records = []
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line.trim()) continue
    try {
      records.push(JSON.parse(line))
    } catch {
      // A rollout may be in the middle of being appended to. A partial final
      // line can be ignored; complete JSON lines before it are still valid.
      if (index === lines.length - 1) continue
    }
  }
  return records
}

function codexUserText(raw) {
  let text = String(raw || '')
  const questionReply = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/i.exec(text)
  if (questionReply) {
    try {
      const parsed = JSON.parse(questionReply[1])
      if (Array.isArray(parsed)) {
        const answer = parsed.map(item => item?.answer).filter(Boolean).join('\n').trim()
        const question = parsed.map(item => item?.question).filter(Boolean).join('\n').trim()
        if (answer) return { text: answer, question: question || undefined }
      }
    } catch {
      // Fall back to treating it as ordinary text.
    }
  }
  text = text
    .replace(/^# AGENTS\.md instructions for [^\n]*\n[\s\S]*?<\/INSTRUCTIONS>\s*/i, '')
    .replace(/<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>/gi, '')
    .replace(/<skills_instructions>[\s\S]*?<\/skills_instructions>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
  text = text.trim()
  if (!text) return null
  return { text }
}

function parseCodexSession(files, config) {
  const messageMap = new Map()
  const turnModels = new Map()
  const models = []
  let meta = null
  let earliestMeta = null

  for (const file of files) {
    for (const record of readCodexFile(file)) {
      if (record.type === 'session_meta' && !meta) meta = record.payload
      if (record.type === 'session_meta') {
        if (!earliestMeta || String(record.payload?.timestamp || '') < String(earliestMeta.timestamp || '')) {
          earliestMeta = record.payload
        }
        continue
      }
      if (record.type === 'turn_context') {
        const turnId = record.payload?.turn_id
        const model = String(record.payload?.model || '').trim()
        if (turnId && model) turnModels.set(turnId, model)
        if (model && !models.includes(model)) models.push(model)
        continue
      }
      if (record.type !== 'response_item' || record.payload?.type !== 'message') continue
      const payload = record.payload
      if (payload.role !== 'user' && payload.role !== 'assistant') continue
      const key = payload.id || [payload.role, record.timestamp, record.ordinal].join(':')
      const text = (payload.content || [])
        .filter(part => part && (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text'))
        .map(part => part.text || '')
        .filter(Boolean)
        .join('\n')
      if (!text.trim()) continue

      if (payload.role === 'user') {
        const parsed = codexUserText(text)
        if (!parsed) continue
        const entry = {
          role: 'user',
          time: String(record.timestamp || ''),
          text: parsed.text,
        }
        if (parsed.question) entry.question = parsed.question
        const previous = messageMap.get(key)
        if (!previous || entry.text.length >= previous.text.length) messageMap.set(key, entry)
        continue
      }

      const phase = payload.phase === 'commentary' ? 'commentary' : (payload.phase === 'final_answer' ? 'final_answer' : undefined)
      const turnId = payload.internal_chat_message_metadata_passthrough?.turn_id || payload.turn_id
      const entry = {
        role: 'assistant',
        time: String(record.timestamp || ''),
        text: text.trim(),
      }
      if (phase) entry.phase = phase
      if (turnId && turnModels.has(turnId)) entry.model = turnModels.get(turnId)
      const previous = messageMap.get(key)
      if (!previous || entry.text.length >= previous.text.length) messageMap.set(key, entry)
    }
  }

  const sessionMeta = earliestMeta || meta
  if (!sessionMeta) return null
  const messages = [...messageMap.values()].filter(entry => entry.time)
  messages.sort((a, b) => {
    const delta = new Date(a.time) - new Date(b.time)
    if (delta) return delta
    if (a.role !== b.role) return a.role === 'user' ? -1 : 1
    return 0
  })
  if (!messages.some(message => message.role === 'user') ||
      !messages.some(message => message.role === 'assistant')) return null

  const sessionId = sessionMeta.session_id || meta?.id || files[0]
  const override = config.conversationTitles?.[sessionId]
  const firstUser = messages.find(message => message.role === 'user')
  const title = override || titleFromText(firstUser?.text || sessionMeta.cwd || '')
  const createdAt = String(earliestMeta?.timestamp || messages[0].time)
  return {
    kind: 'generated',
    sourceKey: 'codex',
    source: 'Codex',
    sessionId,
    slug: 'codex-' + String(sessionId).slice(0, 8),
    title,
    createdAt: toIso(createdAt),
    updatedAt: messages[messages.length - 1].time,
    models,
    messages,
  }
}

// ---- Export -----------------------------------------------------------------

function dedupeSlug(conversation, used) {
  let slug = conversation.slug
  if (!used.has(slug)) { used.add(slug); return slug }
  let n = 2
  while (used.has(slug + '-' + n)) n++
  slug = slug + '-' + n
  used.add(slug)
  conversation.slug = slug
  return slug
}

function conversationMarkdown(conversation) {
  const lines = []
  lines.push('---')
  lines.push('title: ' + yamlString(conversation.title))
  lines.push('source: ' + yamlString(conversation.source))
  lines.push('session_id: ' + yamlString(conversation.sessionId))
  lines.push('created: ' + yamlString(conversation.createdAt))
  lines.push('updated: ' + yamlString(conversation.updatedAt))
  lines.push('models: ' + (conversation.models.length ? yamlString(conversation.models.join(', ')) : '[]'))
  lines.push('messages: ' + conversation.messages.length)
  lines.push('---')
  lines.push('')
  lines.push('# ' + conversation.title)
  lines.push('')
  const meta = [conversation.source, formatDate(conversation.createdAt), conversation.messages.length + ' 条消息']
  if (conversation.models.length) meta.push('模型 ' + conversation.models.join('、'))
  lines.push('> ' + meta.join(' · '))
  lines.push('')

  for (const message of conversation.messages) {
    if (message.role === 'user') {
      lines.push('**我** · ' + formatDateTime(message.time))
      lines.push('')
      if (message.question) {
        lines.push('> **AI 的追问**：' + message.question.replace(/\s*\n\s*/g, ' '))
        lines.push('>')
      }
      const bodyLines = String(message.text).split('\n')
      lines.push(bodyLines.map(line => line ? '> ' + line : '>').join('\n'))
      lines.push('')
    } else {
      const label = message.phase === 'commentary' ? 'AI · 过程' : 'AI'
      const header = ['**' + label + '**']
      if (message.model) header.push(message.model)
      header.push(formatDateTime(message.time))
      lines.push(header.join(' · '))
      lines.push('')
      lines.push(String(message.text).replace(/\s+$/g, ''))
      lines.push('')
    }
  }
  lines.push('---')
  lines.push('')
  lines.push('*由 `node blog.cjs sync` 从本地会话记录自动导出。这里只保留提问与回答正文，省略了系统提示、工具调用和运行日志。*')
  lines.push('')
  return lines.join('\n')
}

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false
  fs.writeFileSync(file, content)
  return true
}

function syncConversations({ root, config, log = console.log }) {
  const hidden = new Set(config.hiddenSessions || [])
  if (process.env.DSH_SESSION_ID) hidden.add(process.env.DSH_SESSION_ID)
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
  const workspace = pathKey(root)
  const outDir = path.join(root, 'content', 'conversations')
  const manifestFile = path.join(outDir, '.manifest.json')
  fs.mkdirSync(outDir, { recursive: true })

  let previousManifest = {}
  if (fs.existsSync(manifestFile)) {
    try {
      previousManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).generated || {}
    } catch {
      previousManifest = {}
    }
  }
  const previous = previousManifest && typeof previousManifest === 'object' ? previousManifest : {}
  const nextManifest = { exportedBy: 'node blog.cjs sync', generated: {} }
  const availableSources = new Set()
  const usedSlugs = new Set()
  let changedFiles = 0
  const exported = []

  const addConversation = conversation => {
    if (hidden.has(conversation.sessionId)) {
      log('隐藏  ' + conversation.source + ' / ' + conversation.title)
      return
    }
    if (conversation.updatedAt < conversation.createdAt) conversation.updatedAt = conversation.createdAt
    dedupeSlug(conversation, usedSlugs)
    const json = {
      version: 1,
      slug: conversation.slug,
      kind: conversation.kind,
      source: conversation.source,
      sourceKey: conversation.sourceKey,
      sessionId: conversation.sessionId,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      models: conversation.models,
      messages: conversation.messages,
    }
    const jsonFile = path.join(outDir, conversation.slug + '.json')
    const mdFile = path.join(outDir, conversation.slug + '.md')
    if (writeIfChanged(jsonFile, JSON.stringify(json, null, 2) + '\n')) changedFiles++
    if (writeIfChanged(mdFile, conversationMarkdown(json))) changedFiles++
    nextManifest.generated[conversation.slug] = {
      sourceKey: conversation.sourceKey,
      sessionId: conversation.sessionId,
    }
    exported.push(conversation)
  }

  // DeepSeek Harness
  const dshRoot = path.join(dshHome, 'sessions')
  if (fs.existsSync(dshRoot)) {
    availableSources.add('dsh')
    const summaries = []
    let current = 0
    let hiddenCount = 0
    let emptyCount = 0
    let wrongWorkspace = 0
    for (const entry of findDshSessionFiles(dshHome)) {
      let records
      try {
        records = readDshRecords(entry.file)
      } catch (error) {
        log('跳过无法解析的 DSH 会话 ' + entry.file + '：' + error.message)
        continue
      }
      const header = records.find(item => item.type === 'session')
      if (!header) continue
      if (pathKey(header.cwd) !== workspace) { wrongWorkspace++; continue }
      const conversation = buildDshConversation(records, config)
      if (!conversation) { emptyCount++; continue }
      if (hidden.has(conversation.sessionId)) {
        hiddenCount++
        log('隐藏  ' + conversation.source + ' / ' + conversation.title)
        continue
      }
      addConversation(conversation)
      current++
      summaries.push(conversation.title)
    }
    log('DeepSeek Harness：导出 ' + current + ' 个会话；跳过无回复 ' + emptyCount +
      ' 个、隐藏 ' + hiddenCount + ' 个、其他工作区 ' + wrongWorkspace + ' 个')
  } else {
    log('未找到 DeepSeek Harness 会话目录：' + dshRoot + '（保留已导出的文件）')
  }

  // Codex
  const codexRoot = path.join(codexHome, 'sessions')
  const codexArchiveRoot = path.join(codexHome, 'archived_sessions')
  if (fs.existsSync(codexRoot) || fs.existsSync(codexArchiveRoot)) {
    availableSources.add('codex')
    const grouped = new Map()
    let subagentFiles = 0
    let wrongWorkspace = 0
    for (const file of findCodexFiles(codexHome)) {
      const records = readCodexFile(file)
      const meta = records.find(record => record.type === 'session_meta')?.payload
      if (!meta) continue
      if (meta.source && typeof meta.source === 'object' && meta.source.subagent) { subagentFiles++; continue }
      if (pathKey(meta.cwd) !== workspace) { wrongWorkspace++; continue }
      const id = meta.session_id || meta.id || file
      if (!grouped.has(id)) grouped.set(id, [])
      grouped.get(id).push(file)
    }
    let current = 0
    let emptyCount = 0
    let hiddenCount = 0
    for (const [id, files] of grouped) {
      const conversation = parseCodexSession(files, config)
      if (!conversation) { emptyCount++; continue }
      if (hidden.has(conversation.sessionId)) {
        hiddenCount++
        log('隐藏  ' + conversation.source + ' / ' + conversation.title)
        continue
      }
      if (!availableSources.has('dsh')) {
        // The file-based DSH slot is still empty when DSH does not exist, so
        // slug collisions only need checking against the used set below.
      }
      addConversation(conversation)
      current++
    }
    log('Codex：导出 ' + current + ' 个会话；跳过无回复 ' + emptyCount +
      ' 个、隐藏 ' + hiddenCount + ' 个、子代理 ' + subagentFiles + ' 个、其他工作区 ' + wrongWorkspace + ' 个')
  } else {
    log('未找到 Codex 会话目录：' + codexRoot + '（保留已导出的文件）')
  }

  // Remove files generated for sessions that no longer exist or are hidden.
  // If a source directory is unavailable, keep its old exports untouched.
  let removed = 0
  for (const [slug, info] of Object.entries(previous)) {
    if (nextManifest.generated[slug]) continue
    if (!availableSources.has(info?.sourceKey)) continue
    for (const extension of ['.json', '.md']) {
      const file = path.join(outDir, slug + extension)
      if (fs.existsSync(file)) { fs.unlinkSync(file); removed++ }
    }
  }
  writeIfChanged(manifestFile, JSON.stringify(nextManifest, null, 2) + '\n')

  exported.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
  log('已导出 ' + exported.length + ' 个对话；写入 ' + changedFiles + ' 个文件；清理 ' + removed + ' 个过期文件')
  log('输出目录：' + path.relative(root, outDir))
  return exported
}

module.exports = {
  formatDate,
  formatDateTime,
  syncConversations,
  readDshRecords,
  findDshSessionFiles,
  findCodexFiles,
}
