'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { syncConversations } = require('./blog/sessions.cjs')
const { buildSite } = require('./blog/site.cjs')

const ROOT = __dirname

const HELP = `智能理论研究笔记 · 博客工具

用法：
  node blog.cjs sync      从 DeepSeek Harness 与 Codex 的 ToI 会话导出对话
  node blog.cjs build     生成静态博客到 site/，并更新根目录的工作简报
  node blog.cjs update    sync + build
  node blog.cjs serve     本地预览 site/（默认 http://127.0.0.1:4173）
  node blog.cjs check     只检查 site/ 中已有的站内链接

选项：
  --port 4173             serve 使用的端口
  --no-check              build 后不检查站内链接（不推荐）

自动导出只保留提问与回答正文；系统提示、工具调用和运行日志不会进入
content/conversations/。正在进行的 DSH 会话会自动跳过，也可以在
blog.config.json 的 hiddenSessions 中隐藏具体会话。`

function loadConfig() {
  const file = path.join(ROOT, 'blog.config.json')
  if (!fs.existsSync(file)) throw new Error('找不到 blog.config.json')
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error('blog.config.json 不是有效 JSON：' + error.message)
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
}

function serve({ config, port = 4173, log = console.log }) {
  const siteDir = path.resolve(ROOT, config.output || 'site')
  if (!fs.existsSync(path.join(siteDir, 'index.html'))) {
    throw new Error('还没有生成站点，请先运行 node blog.cjs build')
  }
  const server = http.createServer((request, response) => {
    const fail = (status, message) => {
      response.writeHead(status, { 'Content-Type': MIME['.txt'] })
      response.end(message)
    }
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': MIME['.txt'] })
        response.end('Method Not Allowed')
        return
      }
      const url = new URL(request.url, 'http://127.0.0.1')
      let pathname = decodeURIComponent(url.pathname)
      if (pathname.endsWith('/')) pathname += 'index.html'
      let file = path.resolve(siteDir, '.' + pathname)
      if (file !== siteDir && !file.startsWith(siteDir + path.sep)) {
        fail(403, 'Forbidden')
        return
      }
      let stat
      try {
        stat = fs.statSync(file)
        if (stat.isDirectory()) {
          file = path.join(file, 'index.html')
          stat = fs.statSync(file)
        }
      } catch {
        const notFound = path.join(siteDir, '404.html')
        if (fs.existsSync(notFound)) {
          const html = fs.readFileSync(notFound, 'utf8')
          response.writeHead(404, { 'Content-Type': MIME['.html'] })
          response.end(request.method === 'HEAD' ? undefined : html)
        } else {
          fail(404, 'Not Found')
        }
        return
      }
      if (!stat.isFile()) {
        fail(404, 'Not Found')
        return
      }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
      })
      if (request.method === 'HEAD') {
        response.end()
        return
      }
      fs.createReadStream(file).pipe(response)
    } catch (error) {
      fail(400, 'Bad Request')
    }
  })
  server.listen(port, '127.0.0.1', () => {
    log('本地预览：http://127.0.0.1:' + port + '/')
    log('按 Ctrl+C 停止。')
  })
  return server
}

function main() {
  const args = process.argv.slice(2)
  const command = args[0] || 'help'
  const noCheck = args.includes('--no-check')
  const portFlag = args.indexOf('--port')
  const portEquals = args.find(arg => arg.startsWith('--port='))
  const portValue = portEquals
    ? portEquals.slice(7)
    : (portFlag >= 0 ? (args[portFlag + 1] || '') : '')
  const port = portValue ? Number(portValue) : 4173
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效：' + portValue)

  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP)
    return
  }

  const config = loadConfig()
  if (command === 'sync') {
    syncConversations({ root: ROOT, config, log: console.log })
    return
  }
  if (command === 'build') {
    buildSite({ root: ROOT, config, log: console.log, check: !noCheck })
    return
  }
  if (command === 'update') {
    syncConversations({ root: ROOT, config, log: console.log })
    buildSite({ root: ROOT, config, log: console.log, check: !noCheck })
    return
  }
  if (command === 'check') {
    const { checkSiteLinks } = require('./blog/site.cjs')
    const siteDir = path.resolve(ROOT, config.output || 'site')
    if (!fs.existsSync(siteDir)) throw new Error('还没有生成站点，请先运行 node blog.cjs build')
    const broken = checkSiteLinks(siteDir)
    if (broken.length) {
      for (const entry of broken.slice(0, 50)) console.log(entry.page + ' -> ' + entry.href)
      throw new Error('站内链接检查发现 ' + broken.length + ' 个问题')
    }
    console.log('站内链接检查通过。')
    return
  }
  if (command === 'serve') {
    serve({ config, port })
    return
  }
  throw new Error('未知命令：' + command + '\n\n' + HELP)
}

try {
  main()
} catch (error) {
  console.error('错误：' + (error && error.message ? error.message : String(error)))
  process.exitCode = 1
}
