'use strict'

// A small, dependency-free Markdown renderer for the blog. It covers the
// constructs used by this workspace: ATX headings, paragraphs, emphasis,
// links, code spans and fences, blockquotes, tables, lists and details blocks.
// Raw HTML is escaped unless a caller explicitly enables details blocks.

const escapeHtml = value => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

const isCjk = ch => /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/u.test(ch)

function joinSoftLines(lines) {
  let out = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!out) { out = line; continue }
    const left = out.slice(-1)
    const right = line[0]
    out += (isCjk(left) || isCjk(right)) ? line : ' ' + line
  }
  return out
}

const isBlank = line => /^[ \t]*$/.test(line)
const leadingSpaces = line => {
  const m = /^[ \t]*/.exec(line)[0]
  return m.replace(/\t/g, '    ').length
}
const expandLeadingTabs = line => {
  const lead = /^[ \t]*/.exec(line)[0]
  return lead.replace(/\t/g, '    ') + line.slice(lead.length)
}
const dedent = (line, amount) => {
  const lead = /^ */.exec(line)[0]
  return line.slice(Math.min(lead.length, amount))
}
const matchListItem = line => {
  const m = /^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/.exec(line)
  if (!m) return null
  return {
    indent: m[1].replace(/\t/g, '    ').length,
    marker: m[2],
    ordered: /\d/.test(m[2]),
    markerLen: m[2].length,
    text: m[3],
  }
}
const fenceStart = line => {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line)
  if (!m) return null
  const info = m[2].trim()
  if (m[1][0] === '`' && info.includes('`')) return null
  return { fence: m[1][0], length: m[1].length, info: info.split(/\s+/)[0] || '' }
}
const isFenceClose = (line, fence, length) => {
  const re = new RegExp('^ {0,3}' + (fence === '`' ? '`' : '~') + '{' + length + ',}[ \\t]*$')
  return re.test(line)
}
const ATX = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/
const HR = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const BQ = /^ {0,3}>/

function isSeparatorRow(line) {
  return /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/.test(line)
}
function looksLikeTable(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && isSeparatorRow(lines[i + 1])
}
function isDetailsStart(line, opts) {
  return !!opts.allowDetails && /^[ \t]*<details(?:\s[^>]*)?>/i.test(line)
}
function startsBlockAt(lines, i, opts) {
  const line = lines[i]
  return isBlank(line) || ATX.test(line) || HR.test(line) || BQ.test(line) ||
    !!fenceStart(line) || !!matchListItem(line) || looksLikeTable(lines, i) ||
    isDetailsStart(line, opts)
}

function splitTableRow(line) {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  const cells = []
  let current = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { current += '|'; i++; continue }
    if (s[i] === '|') { cells.push(current.trim()); current = ''; continue }
    current += s[i]
  }
  cells.push(current.trim())
  return cells
}

function parseDetails(lines, start, opts) {
  const first = lines[start]
  const m = /^[ \t]*<details(?:\s[^>]*)?>[ \t]*(?:<summary>([\s\S]*?)<\/summary>)?[ \t]*(.*)$/i.exec(first)
  if (!m) return null
  const summary = m[1] || ''
  let tail = m[2] || ''
  const inner = []
  let depth = 1
  let end = -1
  if (tail.trim()) {
    const opens = (tail.match(/<details\b/gi) || []).length
    const closes = (tail.match(/<\/details>/gi) || []).length
    depth += opens - closes
    if (depth <= 0) {
      end = start
    } else {
      inner.push(tail)
    }
  }
  if (end < 0) {
    for (let j = start + 1; j < lines.length; j++) {
      const line = lines[j]
      const opens = (line.match(/<details\b/gi) || []).length
      const closes = (line.match(/<\/details>/gi) || []).length
      if (!opens && closes && depth - closes <= 0) {
        // Only treat a line as the closing line when there is no content
        // besides the closing tag; this is how <details> is written here.
        if (/^[ \t]*<\/details>[ \t]*$/i.test(line)) {
          end = j
          break
        }
        // If content and a closing tag share a line, keep scanning from the
        // text before the closing tag.
        const before = line.slice(0, line.search(/<\/details>/i))
        if (before.trim()) inner.push(before)
        depth -= closes
        if (depth <= 0) { end = j; break }
        continue
      }
      if (opens) depth += opens
      if (closes) depth -= closes
      if (depth <= 0) { end = j; break }
      inner.push(line)
    }
  }
  if (end < 0) return null
  const summaryHtml = renderInline(summary, null, opts)
  return {
    html: '<details><summary>' + summaryHtml + '</summary>' + parseBlocks(inner, opts) + '</details>',
    next: end + 1,
  }
}

function parseTable(lines, start, opts) {
  const header = splitTableRow(lines[start])
  const delimiter = splitTableRow(lines[start + 1])
  const align = delimiter.map(cell => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return ''
  })
  const attrs = index => align[index] ? ' style="text-align:' + align[index] + '"' : ''
  const cell = (tag, content, index) =>
    '<' + tag + attrs(index) + '>' + renderInline(content, null, opts) + '</' + tag + '>'
  let i = start + 2
  const rows = []
  while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
    if (/^ {0,3}(?:#{1,6}\s|>|`{3,}|~{3,})/.test(lines[i])) break
    rows.push(splitTableRow(lines[i]))
    i++
  }
  const head = '<thead><tr>' + header.map((c, n) => cell('th', c, n)).join('') + '</tr></thead>'
  const body = rows.length
    ? '<tbody>' + rows.map(row => {
        const cells = header.map((_, n) => row[n] ?? '')
        return '<tr>' + cells.map((c, n) => cell('td', c, n)).join('') + '</tr>'
      }).join('') + '</tbody>'
    : ''
  return { html: '<div class="table-wrap"><table>' + head + body + '</table></div>', next: i }
}

function parseBlockquote(lines, start, opts) {
  const quoted = []
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    if (BQ.test(line)) {
      quoted.push(line.replace(/^ {0,3}>[ \t]?/, ''))
      i++
      continue
    }
    if (isBlank(line)) {
      let k = i + 1
      while (k < lines.length && isBlank(lines[k])) k++
      if (k < lines.length && BQ.test(lines[k])) {
        quoted.push('')
        i++
        continue
      }
      break
    }
    // Lazy continuation of a quoted paragraph.
    if (!startsBlockAt(lines, i, opts)) {
      quoted.push(line)
      i++
      continue
    }
    break
  }
  return { html: '<blockquote>' + parseBlocks(quoted, opts) + '</blockquote>', next: i }
}

function parseList(lines, start, opts) {
  const first = matchListItem(lines[start])
  if (!first) return null
  const base = first.indent
  const ordered = first.ordered
  let startNumber = ordered ? parseInt(first.marker, 10) : 1
  const items = []
  let i = start
  while (i < lines.length) {
    const m = matchListItem(lines[i])
    if (!m || m.indent !== base || m.ordered !== ordered) break
    const contentIndent = base + m.markerLen + 1
    const contentLines = [m.text]
    let j = i + 1
    while (j < lines.length) {
      const line = lines[j]
      if (isBlank(line)) {
        let k = j + 1
        while (k < lines.length && isBlank(lines[k])) k++
        if (k >= lines.length) { j = k; break }
        const next = matchListItem(lines[k])
        if (next && next.indent <= base) { j = k; break }
        if (leadingSpaces(lines[k]) < contentIndent && !BQ.test(lines[k])) { j = k; break }
        contentLines.push('')
        j++
        continue
      }
      const lm = matchListItem(line)
      if (lm) {
        if (lm.indent <= base) break
        contentLines.push(dedent(line, contentIndent))
        j++
        continue
      }
      if (leadingSpaces(line) < contentIndent) {
        if (startsBlockAt(lines, j, opts)) break
        contentLines.push(line.trim())
        j++
        continue
      }
      contentLines.push(dedent(line, contentIndent))
      j++
    }
    items.push(contentLines)
    i = j
    let k = i
    while (k < lines.length && isBlank(lines[k])) k++
    if (k < lines.length) {
      const next = matchListItem(lines[k])
      if (next && next.indent === base && next.ordered === ordered) { i = k; continue }
    }
    break
  }
  const renderItem = content => {
    while (content.length && isBlank(content[0])) content.shift()
    while (content.length && isBlank(content[content.length - 1])) content.pop()
    if (!content.length) return '<li></li>'
    let inner = parseBlocks(content, opts)
    const single = /^<p>([\s\S]*?)<\/p>$/.exec(inner)
    if (single) inner = single[1]
    return '<li>' + inner + '</li>'
  }
  const tag = ordered ? 'ol' : 'ul'
  const startAttr = ordered && startNumber !== 1 ? ' start="' + startNumber + '"' : ''
  return { html: '<' + tag + startAttr + '>' + items.map(renderItem).join('') + '</' + tag + '>', next: i }
}

function parseBlocks(lines, opts) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (isBlank(line)) { i++; continue }

    if (isDetailsStart(line, opts)) {
      const details = parseDetails(lines, i, opts)
      if (details) { out.push(details.html); i = details.next; continue }
    }

    const fence = fenceStart(line)
    if (fence) {
      i++
      const code = []
      while (i < lines.length && !isFenceClose(lines[i], fence.fence, fence.length)) {
        code.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const cls = fence.info ? ' class="language-' + escapeHtml(fence.info.replace(/[^\w-]/g, '')) + '"' : ''
      out.push('<pre><code' + cls + '>' + escapeHtml(code.join('\n')) + '</code></pre>')
      continue
    }

    const heading = ATX.exec(line)
    if (heading) {
      const level = Math.min(6, heading[1].length + (opts.headingOffset || 0))
      out.push('<h' + level + '>' + renderInline(heading[2], null, opts) + '</h' + level + '>')
      i++
      continue
    }

    if (HR.test(line)) { out.push('<hr>'); i++; continue }

    if (looksLikeTable(lines, i)) {
      const table = parseTable(lines, i, opts)
      out.push(table.html)
      i = table.next
      continue
    }

    if (BQ.test(line)) {
      const quote = parseBlockquote(lines, i, opts)
      out.push(quote.html)
      i = quote.next
      continue
    }

    if (matchListItem(line)) {
      const list = parseList(lines, i, opts)
      if (list) { out.push(list.html); i = list.next; continue }
    }

    const para = []
    while (i < lines.length && !isBlank(lines[i]) &&
           (para.length === 0 || !startsBlockAt(lines, i, opts))) {
      para.push(lines[i])
      i++
    }
    out.push('<p>' + renderInline(joinSoftLines(para), null, opts) + '</p>')
  }
  return out.join('\n')
}

// ---- inline -----------------------------------------------------------------

function parseBracketEnd(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue }
    if (text[i] === '[') depth++
    else if (text[i] === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function parseLinkAt(text, start, image) {
  const open = start + (image ? 1 : 0)
  const close = parseBracketEnd(text, open)
  if (close < 0 || text[close + 1] !== '(') return null
  let k = close + 2
  while (k < text.length && /[ \t\n]/.test(text[k])) k++
  let href = ''
  if (text[k] === '<') {
    k++
    while (k < text.length && text[k] !== '>') {
      if (text[k] === '\n') return null
      if (text[k] === '\\' && k + 1 < text.length) { href += text[k + 1]; k += 2; continue }
      href += text[k++]
    }
    if (text[k] !== '>') return null
    k++
  } else {
    let parens = 0
    while (k < text.length) {
      const c = text[k]
      if (c === '\\' && k + 1 < text.length) { href += text[k + 1]; k += 2; continue }
      if (/[ \t\n]/.test(c)) break
      if (c === '(') { parens++; href += c; k++; continue }
      if (c === ')') {
        if (parens === 0) break
        parens--
        href += c
        k++
        continue
      }
      href += c
      k++
    }
  }
  while (k < text.length && /[ \t\n]/.test(text[k])) k++
  let title = ''
  if (text[k] === '"' || text[k] === "'" || text[k] === '(') {
    const opener = text[k]
    const closer = opener === '(' ? ')' : opener
    k++
    while (k < text.length && text[k] !== closer) {
      if (text[k] === '\\' && k + 1 < text.length) { title += text[k + 1]; k += 2; continue }
      title += text[k++]
    }
    if (text[k] !== closer) return null
    k++
    while (k < text.length && /[ \t\n]/.test(text[k])) k++
  }
  if (text[k] !== ')') return null
  return {
    end: k + 1,
    label: text.slice(open + 1, close),
    href,
    title,
    image,
  }
}

const safeUrl = value => /^\s*(?:javascript|vbscript):/i.test(value) ? '#' : value

function resolveHrefFor(href, kind, opts) {
  if (opts && typeof opts.resolveHref === 'function') return opts.resolveHref(href, kind)
  return href
}

function renderInline(raw, inLink, opts) {
  opts = opts || {}
  const tokens = []
  let text = ''
  let i = 0
  const addToken = html => {
    const id = tokens.length
    tokens.push(html)
    text += '\u0000' + id + '\u0000'
  }

  while (i < raw.length) {
    const ch = raw[i]

    if (ch === '`') {
      let run = 1
      while (raw[i + run] === '`') run++
      const marker = '`'.repeat(run)
      const end = raw.indexOf(marker, i + run)
      if (end >= 0) {
        const content = raw.slice(i + run, end).replace(/\n/g, ' ')
        addToken('<code>' + escapeHtml(content) + '</code>')
        i = end + run
        continue
      }
      text += ch
      i++
      continue
    }

    if (!inLink && ch === '!' && raw[i + 1] === '[') {
      const link = parseLinkAt(raw, i, true)
      if (link) {
        let src = resolveHrefFor(link.href, 'image', opts)
        if (src === null) {
          addToken('<span class="missing-asset" title="原文件不在工作区">[' +
            escapeHtml(link.label || '缺失的图片') + ']</span>')
        } else {
          src = safeUrl(src)
          const title = link.title ? ' title="' + escapeHtml(link.title) + '"' : ''
          addToken('<img src="' + escapeHtml(src) + '" alt="' + escapeHtml(link.label) + '"' + title + ' loading="lazy">')
        }
        i = link.end
        continue
      }
    }

    if (!inLink && ch === '[') {
      const link = parseLinkAt(raw, i, false)
      if (link) {
        let href = resolveHrefFor(link.href, 'link', opts)
        const label = renderInline(link.label, true, opts)
        if (href === null) {
          addToken('<span class="missing-link" title="原文件不在工作区">' + label + '</span>')
        } else {
          href = safeUrl(href)
          const title = link.title ? ' title="' + escapeHtml(link.title) + '"' : ''
          addToken('<a href="' + escapeHtml(href) + '"' + title + '>' + label + '</a>')
        }
        i = link.end
        continue
      }
    }

    if (ch === '<') {
      const autolink = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/.exec(raw.slice(i))
      if (autolink) {
        const href = safeUrl(autolink[1])
        addToken('<a href="' + escapeHtml(href) + '">' + escapeHtml(autolink[1]) + '</a>')
        i += autolink[0].length
        continue
      }
      const email = /^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(raw.slice(i))
      if (email) {
        addToken('<a href="mailto:' + escapeHtml(email[1]) + '">' + escapeHtml(email[1]) + '</a>')
        i += email[0].length
        continue
      }
    }

    text += ch
    i++
  }

  let html = escapeHtml(text)
  html = html
    .replace(/\*\*\*([\s\S]+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([\s\S]+?)__/g, '<strong>$1</strong>')
    .replace(/~~([\s\S]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\n]+?)\*/g, '$1<em>$2</em>')
  html = html.replace(/\u0000(\d+)\u0000/g, (_, n) => tokens[Number(n)])
  return html
}

function renderMarkdown(markdown, opts = {}) {
  const lines = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(expandLeadingTabs)
  return parseBlocks(lines, opts)
}

function renderInlineMarkdown(markdown, opts = {}) {
  return renderInline(String(markdown ?? '').replace(/\r\n?/g, '\n'), false, opts)
}

module.exports = {
  escapeHtml,
  renderMarkdown,
  renderInlineMarkdown,
  parseLinkAt,
}
