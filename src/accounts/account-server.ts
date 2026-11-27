import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { BlockList } from 'node:net'
import { renderDialoguePage } from './dialogue-page.js'
import { DialogueError, type HarnessDialogues } from './harness-dialogues.js'
import { renderAccountPage } from './account-page.js'
import { isAccountPlatform } from './account-settings.js'
import type { AccountSetup } from './account-setup.js'
import { accountTerminalCommands } from './terminal-commands.js'

const MAX_REQUEST_BYTES = 8192
export interface AccountOverlay {
  address: string
  prefix: number
  key: Buffer
  cert: Buffer
}

export async function startAccountServer(
  setup: AccountSetup,
  options: { token: string; port?: number; overlay?: AccountOverlay; dialogues?: HarnessDialogues },
) {
  const port = options.port ?? 3790
  if (!/^[!-~]{24,512}$/.test(options.token)) throw new Error('账号面板令牌须为至少 24 个无空格的 ASCII 字符。')
  const expected = digest('accounts:' + options.token)
  const { overlay } = options
  const host = overlay?.address ?? '127.0.0.1'
  const scheme = overlay ? 'https' : 'http'
  const peers = new BlockList()
  peers.addSubnet(host, overlay?.prefix ?? 32, 'ipv4')
  const listener = (req: IncomingMessage, res: ServerResponse) => {
    const peer = req.socket.remoteAddress ?? ''
    const authority = req.headers.host?.toLowerCase() ?? ''
    const allowedNames = overlay ? [host] : [host, 'localhost']
    const localPort = req.socket.localPort
    const defaultPort = overlay ? 443 : 80
    if (!peers.check(peer, 'ipv4') || !allowedNames.some((name) =>
      authority === `${name}:${localPort}` || (localPort === defaultPort && authority === name),
    )) {
      sendJson(res, 403, { error: '请使用账号面板提示的访问地址。' })
      return
    }
    void handleRequest(setup, expected, scheme + '://' + authority, localPort ?? port, req, res, options.dialogues)
  }
  const server = overlay
    ? https.createServer({ key: overlay.key, cert: overlay.cert, minVersion: 'TLSv1.2' }, listener)
    : http.createServer(listener)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const boundPort = address && typeof address === 'object' ? address.port : port
  return {
    url: `${scheme}://${host}:${boundPort}`,
    async close(): Promise<void> {
      await new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
      await Promise.all([setup.close(), options.dialogues?.close()])
    },
  }
}

function digest(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest()
}

async function handleRequest(
  setup: AccountSetup,
  expected: Buffer,
  origin: string,
  port: number,
  req: IncomingMessage,
  res: ServerResponse,
  dialogues?: HarnessDialogues,
): Promise<void> {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  const auth = req.headers.authorization?.match(/^Basic ([A-Za-z0-9+/]+={0,2})$/i)?.[1]
  if (!auth || !timingSafeEqual(expected, digest(Buffer.from(auth, 'base64')))) {
    res.setHeader('www-authenticate', 'Basic realm="DeepSeek Space Accounts", charset="UTF-8"')
    sendJson(res, 401, { error: '请输入账号面板的访问令牌。' })
    return
  }
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  try {
    if (req.method === 'GET' && (pathname === '/' || (pathname === '/dialogues' && dialogues))) {
      const nonce = randomBytes(18).toString('base64')
      res.setHeader('content-security-policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(pathname === '/' ? renderAccountPage(nonce, Boolean(dialogues), port) : renderDialoguePage(nonce))
      return
    }
    if (dialogues && req.method === 'GET' && pathname === '/api/dialogues') {
      sendJson(res, 200, { sessions: await dialogues.list(), sendEnabled: dialogues.permission().enabled })
      return
    }
    const session = dialogues && pathname.match(/^\/api\/dialogues\/([A-Za-z0-9_-]{1,160})$/)?.[1]
    if (dialogues && session && req.method === 'GET') {
      const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
      const rawBefore = params.get('before')
      const before = rawBefore === null ? undefined : Number(rawBefore)
      if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) {
        sendJson(res, 400, { error: '消息位置无效。' })
        return
      }
      const query = params.get('q') ?? ''
      if (query.length > 120) {
        sendJson(res, 400, { error: '查找文字最多 120 个字符。' })
        return
      }
      sendJson(res, 200, await dialogues.messages(session, before, query))
      return
    }
    if (dialogues && session && req.method === 'POST') {
      if (!isSameOriginJson(req, origin)) {
        sendJson(res, 403, { error: '请从对话面板提交。' })
        return
      }
      const fields = await readFields(req)
      await dialogues.send(session, typeof fields.text === 'string' ? fields.text.trim() : '')
      sendJson(res, 200, { sent: true })
      return
    }
    if (req.method === 'GET' && pathname === '/api/accounts') {
      sendJson(res, 200, await setup.liveStatus())
      return
    }
    if (req.method === 'GET' && pathname === '/api/companion') {
      sendJson(res, 200, setup.companion.overview())
      return
    }
    if (req.method === 'GET' && pathname === '/api/memories') {
      const query = new URL(req.url ?? '/', origin).searchParams.get('q') ?? ''
      sendJson(res, 200, { memories: setup.companion.memories(query) })
      return
    }
    const companionSection = pathname.match(/^\/api\/companion\/(persona|laya|qzone|speech|features|sticker-labels|model-key)$/)?.[1] as
      'persona' | 'laya' | 'qzone' | 'speech' | 'features' | 'sticker-labels' | 'model-key' | undefined
    const memoryChange = pathname.match(/^\/api\/memories\/(\d+)\/(edit|delete)$/)
    if (req.method === 'POST' && (companionSection || pathname === '/api/memories' || memoryChange)) {
      if (!isSameOriginJson(req, origin)) {
        sendJson(res, 403, { error: '请从伴侣面板提交。' })
        return
      }
      const fields = await readFields(req)
      try {
        if (companionSection) {
          setup.companion.save(companionSection, fields)
          sendJson(res, 200, { saved: true })
        } else if (memoryChange) {
          const id = Number(memoryChange[1])
          if (memoryChange[2] === 'edit') {
            const memory = setup.companion.editMemory(id, fields)
            sendJson(res, memory ? 200 : 404, memory ? { memory } : { error: '这条记忆已经删除或不存在。' })
          } else {
            const deleted = setup.companion.deleteMemory(id)
            sendJson(res, deleted ? 200 : 404, deleted ? { deleted } : { error: '这条记忆已经删除或不存在。' })
          }
        } else {
          sendJson(res, 201, { memory: setup.companion.addMemory(fields) })
        }
      } catch (error) {
        const detail = (error as NodeJS.ErrnoException).code ? '无法保存本机设置。' : (error as Error).message
        sendJson(res, 400, { error: detail })
      }
      return
    }
    if (pathname === '/api/preferences' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'POST') {
        if (!isSameOriginJson(req, origin)) {
          sendJson(res, 403, { error: '请从设置面板提交。' })
          return
        }
        const fields = await readFields(req)
        try {
          setup.savePreferences(fields)
        } catch (error) {
          sendJson(res, 400, { error: (error as NodeJS.ErrnoException).code ? '无法写入回复设置。' : (error as Error).message })
          return
        }
      }
      sendJson(res, 200, setup.preferences())
      return
    }
    const qr = pathname.match(/^\/api\/accounts\/(bilibili|douyin|wechat)\/qr$/)?.[1]
    if (req.method === 'GET' && (qr === 'bilibili' || qr === 'douyin' || qr === 'wechat')) {
      const image = qr === 'wechat' ? setup.weixin.qr() : setup.loginQr(qr)
      if (!image) {
        sendJson(res, 404, { error: '扫码图尚未准备或已失效。' })
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(image)
      return
    }
    const wechatAction = pathname.match(/^\/api\/accounts\/wechat\/(remote-login|remote-cancel|pin)$/)?.[1]
    if (req.method === 'POST' && wechatAction) {
      if (!isSameOriginJson(req, origin)) {
        sendJson(res, 403, { error: '请从账号面板提交。' })
        return
      }
      const fields = await readFields(req)
      if (wechatAction === 'remote-cancel') {
        setup.weixin.cancel()
        sendJson(res, 200, { ok: true })
      } else if (wechatAction === 'pin') {
        if (setup.weixin.submitPin(fields.code)) sendJson(res, 202, { ok: true })
        else sendJson(res, 400, { error: '仅在微信页面提示验证码时提交手机显示的数字。' })
      } else if (setup.weixin.start()) sendJson(res, 202, { ok: true })
      else sendJson(res, 409, { error: '已有微信授权或扫码操作进行中。' })
      return
    }
    const match = pathname.match(/^\/api\/accounts\/(qq|bilibili|douyin)\/(save|contact|login|verify|remote-login|remote-cancel|remote-confirm|pair)$/)
    if (!match || req.method !== 'POST') {
      sendJson(res, 404, { error: '找不到这项账号操作。' })
      return
    }
    if (!isSameOriginJson(req, origin)) {
      sendJson(res, 403, { error: '请从账号面板提交。' })
      return
    }
    const [, platform, action] = match
    if (!isAccountPlatform(platform)) return
    const fields = await readFields(req)
    if (action === 'contact') {
      try {
        sendJson(res, 200, setup.saveContacts(platform, fields))
      } catch (error) {
        const detail = (error as NodeJS.ErrnoException).code ? '无法保存联系人设置。' : (error as Error).message
        sendJson(res, 400, { error: detail })
      }
      return
    }
    if (platform === 'qq') {
      const grantError = { error: '请输入仍有效且未使用的终端授权码。' }
      if (action === 'save') {
        try {
          const saved = setup.saveQqFromPanel(fields)
          if (saved === undefined) sendJson(res, 403, grantError)
          else sendJson(res, 200, { saved })
        } catch (error) {
          const detail = error instanceof SyntaxError || (error as NodeJS.ErrnoException).code
            ? '无法保存 QQ 配置，请检查本机设置文件。' : (error as Error).message
          sendJson(res, 400, { error: detail })
        }
      } else if (action === 'pair') {
        const pairing = setup.pairQqFromPanel(fields.setupCode)
        if (pairing === undefined) sendJson(res, 403, grantError)
        else if (pairing === null) sendJson(res, 409, { error: '请先保存官方机器人的 AppID、AppSecret 和回调端口。' })
        else sendJson(res, 200, pairing)
      } else {
        sendJson(res, 400, { error: 'QQ 私聊请通过 OneBot 或官方机器人配置。' })
      }
    } else if (action === 'save') {
      sendJson(res, 403, { error: `请在 Ubuntu 终端运行 ${accountTerminalCommands().accounts} ${platform}。` })
    } else if (action === 'remote-login') {
      const started = setup.startRemoteLogin(platform)
      sendJson(res, started ? 202 : 409, started ? { started } : { error: '该平台已有登录操作。' })
    } else if (action === 'remote-cancel') {
      setup.cancelRemoteLogin(platform)
      sendJson(res, 200, { ok: true })
    } else if (action === 'remote-confirm') {
      const accepted = platform === 'douyin' && setup.confirmDouyinLogin()
      sendJson(res, accepted ? 202 : 409, accepted ? { accepted } : { error: '当前没有等待确认的抖音登录。' })
    } else if (action === 'pair') {
      sendJson(res, 404, { error: '该平台无需 QQ 绑定码。' })
    } else if (action === 'login') {
      const started = setup.startLogin(platform)
      sendJson(res, started ? 202 : 409, started ? { started } : { error: '该平台已有登录或检查操作正在运行。' })
    } else {
      sendJson(res, 200, { login: await setup.verify(platform) })
    }
  } catch (error) {
    if (error instanceof InvalidAccountRequest || error instanceof DialogueError) sendJson(res, error.status, { error: error.message })
    else sendJson(res, 500, { error: '无法读取账号配置，请检查本机配置文件。' })
  }
}

function isSameOriginJson(req: IncomingMessage, origin: string): boolean {
  return req.headers.origin === origin && req.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
}

class InvalidAccountRequest extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function readFields(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const piece of req) {
    const chunk = Buffer.from(piece)
    size += chunk.length
    if (size > MAX_REQUEST_BYTES) throw new InvalidAccountRequest(413, '账号表单内容过长。')
    chunks.push(chunk)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    // Return the same error for malformed JSON and unsupported values.
  }
  throw new InvalidAccountRequest(400, '账号表单格式无效。')
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
