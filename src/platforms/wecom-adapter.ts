import crypto from 'node:crypto'
import http from 'node:http'
import { createLogger } from '../logger.js'
import type { AppConfig, InboundSocialEvent, OutboundPayload } from '../types.js'
import type {
  InboundMessageHandler,
  PlatformMeta,
  RoamBrowseResult,
  SendMessageResult,
  SocialPlatformAdapter,
} from './types.js'
import { formatUmo, parseUmo } from './umo.js'

const logger = createLogger('wecom-adapter')

export interface WeComAdapterDeps {
  fetchFn?: typeof fetch
  listenInbound?: boolean
}

function resolveAesKey(encodingAesKey: string): { aesKey: Buffer; iv: Buffer } {
  const normalized = encodingAesKey.trim()
  if (!normalized) {
    throw new Error('WeCom encodingAesKey is empty.')
  }
  const padded = normalized.endsWith('=') ? normalized : `${normalized}=`
  const aesKey = Buffer.from(padded, 'base64')
  if (aesKey.length !== 32) {
    throw new Error(`Invalid WeCom encodingAesKey length: expected 32 bytes, got ${aesKey.length}`)
  }
  return { aesKey, iv: aesKey.subarray(0, 16) }
}

function pkcs7Pad32(buf: Buffer): Buffer {
  let pad = 32 - (buf.length % 32)
  if (pad === 0) pad = 32
  return Buffer.concat([buf, Buffer.alloc(pad, pad)])
}

function pkcs7Unpad32(buf: Buffer): Buffer {
  if (buf.length === 0) throw new Error('Empty decrypted WeCom payload')
  const pad = buf[buf.length - 1] ?? 0
  if (pad < 1 || pad > 32 || pad > buf.length) {
    throw new Error('Invalid WeCom PKCS#7 padding')
  }
  return buf.subarray(0, buf.length - pad)
}

export function computeWeComSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): string {
  const joined = [token, timestamp, nonce, encrypt].sort().join('')
  return crypto.createHash('sha1').update(joined, 'utf8').digest('hex')
}

export function encryptWeComMessage(
  encodingAesKey: string,
  plaintext: string,
  corpId: string,
): string {
  const { aesKey, iv } = resolveAesKey(encodingAesKey)
  const random16 = crypto.randomBytes(16)
  const msgBuf = Buffer.from(plaintext, 'utf8')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(msgBuf.length, 0)
  const corpBuf = Buffer.from(corpId, 'utf8')

  const raw = pkcs7Pad32(Buffer.concat([random16, lenBuf, msgBuf, corpBuf]))
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(raw), cipher.final()]).toString('base64')
}

export function decryptWeComMessage(
  encodingAesKey: string,
  encryptedBase64: string,
  expectedCorpId?: string,
): string {
  const { aesKey, iv } = resolveAesKey(encodingAesKey)
  const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv)
  decipher.setAutoPadding(false)
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedBase64, 'base64')),
    decipher.final(),
  ])
  const unpadded = pkcs7Unpad32(decrypted)
  if (unpadded.length < 20) {
    throw new Error('Decrypted WeCom payload is too short')
  }
  const msgLen = unpadded.readUInt32BE(16)
  const msgEnd = 20 + msgLen
  if (msgEnd > unpadded.length) {
    throw new Error('Invalid WeCom message length header')
  }
  const plaintext = unpadded.subarray(20, msgEnd).toString('utf8')
  const receivedCorpId = unpadded.subarray(msgEnd).toString('utf8')
  if (expectedCorpId && receivedCorpId !== expectedCorpId) {
    throw new Error(`WeCom corpId mismatch: expected ${expectedCorpId}, got ${receivedCorpId}`)
  }
  return plaintext
}

export function parseWeComXml(xml: string): Record<string, string> {
  const out: Record<string, string> = {}
  const tagRe = /<([A-Za-z0-9_]+)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>/g
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(xml)) !== null) {
    const key = match[1]
    const value = match[2] ?? match[3] ?? ''
    if (key) {
      out[key] = value.trim()
    }
  }
  return out
}

export class WeComAdapter implements SocialPlatformAdapter {
  readonly id = 'wecom' as const
  readonly meta: PlatformMeta = {
    id: 'wecom',
    displayName: '企业微信 / 微信插件 (WeCom)',
    supportsDirectMessage: true,
    supportsPublicPost: false,
    supportsRoam: false,
  }

  private readonly fetchFn: typeof fetch
  private readonly listenInbound: boolean
  private onInbound?: InboundMessageHandler
  private webhookServer: http.Server | null = null
  private accessToken: { value: string; expiresAtMs: number } | null = null
  private stopped = true

  constructor(
    private readonly config: AppConfig,
    private readonly deps: WeComAdapterDeps = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch
    this.listenInbound = deps.listenInbound ?? false
  }

  async start(onInbound?: InboundMessageHandler): Promise<void> {
    this.onInbound = onInbound
    this.stopped = false
    const wecom = this.config.platforms.wecom
    if (!wecom.enabled) return

    if (this.listenInbound && wecom.webhookPort > 0) {
      await this.startWebhookServer()
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.webhookServer) {
      const srv = this.webhookServer
      this.webhookServer = null
      await new Promise<void>((resolve) => {
        srv.closeAllConnections?.()
        srv.close(() => resolve())
      })
    }
  }

  async startWebhookServer(
    port: number = this.config.platforms.wecom.webhookPort,
    host: string = this.config.platforms.wecom.webhookHost,
    webhookPath: string = this.config.platforms.wecom.webhookPath,
  ): Promise<{ host: string; port: number; url: string }> {
    const expectedPath = webhookPath.startsWith('/') ? webhookPath : `/${webhookPath}`
    const srv = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (urlObj.pathname !== expectedPath && urlObj.pathname !== '/') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Not found')
        return
      }

      const { token, encodingAesKey, corpId } = this.config.platforms.wecom
      const method = (req.method ?? 'GET').toUpperCase()
      const msgSignature = urlObj.searchParams.get('msg_signature') ?? ''
      const timestamp = urlObj.searchParams.get('timestamp') ?? ''
      const nonce = urlObj.searchParams.get('nonce') ?? ''

      try {
        if (method === 'GET') {
          const echostr = urlObj.searchParams.get('echostr') ?? ''
          if (!token || !encodingAesKey || !echostr) {
            res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('Missing WeCom verification params')
            return
          }
          const expectedSig = computeWeComSignature(token, timestamp, nonce, echostr)
          if (msgSignature !== expectedSig) {
            res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('Invalid signature')
            return
          }
          const plainEchostr = decryptWeComMessage(encodingAesKey, echostr, corpId || undefined)
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(plainEchostr)
          return
        }

        if (method === 'POST') {
          const rawXml = await readWeComBody(req, 262_144)
          const outer = parseWeComXml(rawXml)
          const encrypt = outer.Encrypt ?? ''
          if (!token || !encodingAesKey || !encrypt) {
            res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('Missing encrypted WeCom payload')
            return
          }
          const expectedSig = computeWeComSignature(token, timestamp, nonce, encrypt)
          if (msgSignature !== expectedSig) {
            res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('Invalid signature')
            return
          }
          const innerXml = decryptWeComMessage(encodingAesKey, encrypt, corpId || undefined)
          await this.handleCallbackEventXml(innerXml)
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('success')
          return
        }

        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Method not allowed')
      } catch (err) {
        logger.warn('WeCom webhook error', err)
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(err instanceof Error ? err.message : 'Bad request')
      }
    })

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(port, host, () => {
        srv.off('error', reject)
        resolve()
      })
    })

    this.webhookServer = srv
    const addr = srv.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : port
    const urlHost = host === '0.0.0.0' ? '127.0.0.1' : host
    const url = `http://${urlHost}:${actualPort}${expectedPath}`
    logger.info(`WeCom callback server listening on ${url}`)
    return { host, port: actualPort, url }
  }

  async handleCallbackEventXml(innerXml: string): Promise<boolean> {
    const parsed = parseWeComXml(innerXml)
    const senderId = parsed.FromUserName ?? ''
    if (!senderId) return false

    const expectedOwner = (this.config.owner.channels.wecomUserId ?? '').trim()
    if (!expectedOwner || senderId !== expectedOwner) {
      logger.debug(`Ignoring WeCom message from non-owner user: ${senderId}`)
      return false
    }

    const msgType = (parsed.MsgType ?? '').toLowerCase()
    let text = ''
    const imageUrls: string[] = []

    if (msgType === 'text') {
      text = parsed.Content ?? ''
    } else if (msgType === 'image') {
      if (parsed.PicUrl) imageUrls.push(parsed.PicUrl)
      text = '[图片消息]'
    } else if (msgType === 'voice') {
      text = parsed.Recognition ? `[语音消息: ${parsed.Recognition}]` : '[语音消息]'
    } else if (msgType === 'link') {
      text = `[分享卡片] ${[parsed.Title, parsed.Url].filter(Boolean).join(' ')}`.trim()
    } else if (msgType === 'event') {
      return false
    } else {
      text = parsed.Content ?? (msgType ? `[${msgType}消息]` : '')
    }

    if (!text && imageUrls.length === 0) return false

    const createSec = Number(parsed.CreateTime ?? 0)
    const event: InboundSocialEvent = {
      platform: 'wecom',
      umo: formatUmo('wecom', 'private', senderId),
      senderId,
      eventKind: 'message',
      text,
      ...(msgType !== 'text' ? { authoredText: '' } : {}),
      imageUrls,
      rawId: parsed.MsgId || undefined,
      receivedAt:
        Number.isFinite(createSec) && createSec > 0
          ? new Date(createSec * 1_000).toISOString()
          : new Date().toISOString(),
    }

    if (this.onInbound) {
      await this.onInbound(event)
    }
    return true
  }

  async getAccessToken(): Promise<string> {
    const now = Date.now()
    if (this.accessToken && now < this.accessToken.expiresAtMs - 120_000) {
      return this.accessToken.value
    }
    const { corpId, corpSecret, apiBase } = this.config.platforms.wecom
    if (!corpId || !corpSecret) {
      throw new Error('WeCom requires corpId and corpSecret.')
    }

    const base = apiBase.replace(/\/$/, '')
    const url = `${base}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`
    const res = await this.fetchFn(url)
    if (!res.ok) {
      throw new Error(`WeCom gettoken failed with HTTP ${res.status}`)
    }
    const json = (await res.json()) as {
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }
    if (json.errcode !== undefined && json.errcode !== 0) {
      throw new Error(`WeCom gettoken error (${json.errcode}): ${json.errmsg ?? ''}`)
    }
    if (!json.access_token) {
      throw new Error('WeCom gettoken missing access_token')
    }

    const expiresSec = Number(json.expires_in ?? 7200)
    this.accessToken = {
      value: json.access_token,
      expiresAtMs: now + expiresSec * 1_000,
    }
    return this.accessToken.value
  }

  async sendMessage(umo: string, payload: OutboundPayload): Promise<SendMessageResult> {
    const wecom = this.config.platforms.wecom
    if (!wecom.enabled) {
      return {
        ok: false,
        platform: 'wecom',
        umo,
        status: 'not_configured',
        error: 'WeCom adapter is disabled.',
      }
    }
    if (!wecom.corpId || !wecom.corpSecret || !wecom.agentId) {
      return {
        ok: false,
        platform: 'wecom',
        umo,
        status: 'not_configured',
        error: 'WeCom requires corpId, agentId, and corpSecret.',
      }
    }

    const { targetId } = parseUmo(umo)
    const contentParts = [payload.text.trim()]
    if (payload.link) contentParts.push(payload.link.trim())
    if (payload.imageUrl) contentParts.push(`[图片] ${payload.imageUrl.trim()}`)
    const content = contentParts.filter(Boolean).join('\n')

    try {
      const token = await this.getAccessToken()
      const base = wecom.apiBase.replace(/\/$/, '')
      const res = await this.fetchFn(
        `${base}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            touser: targetId,
            msgtype: 'text',
            agentid: Number(wecom.agentId) || wecom.agentId,
            text: { content },
          }),
        },
      )
      const json = (await res.json().catch(() => ({}))) as {
        errcode?: number
        errmsg?: string
        msgid?: string
      }
      if (!res.ok || (json.errcode !== undefined && json.errcode !== 0)) {
        return {
          ok: false,
          platform: 'wecom',
          umo,
          status: 'error',
          error: `WeCom send failed (${json.errcode ?? res.status}): ${json.errmsg ?? ''}`,
        }
      }
      return {
        ok: true,
        platform: 'wecom',
        umo,
        status: 'sent',
        messageId: json.msgid,
      }
    } catch (err) {
      return {
        ok: false,
        platform: 'wecom',
        umo,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async browseFeed(): Promise<RoamBrowseResult> {
    return {
      ok: false,
      platform: 'wecom',
      status: 'not_supported',
      items: [],
      error: 'WeCom is a messaging-only channel.',
    }
  }

  async checkStatus(): Promise<{ ready: boolean; detail: string }> {
    const wecom = this.config.platforms.wecom
    if (!wecom.enabled) return { ready: false, detail: 'disabled' }
    const ready = Boolean(wecom.corpId && wecom.agentId && wecom.corpSecret)
    return {
      ready,
      detail: ready
        ? `WeCom ready (agentId=${wecom.agentId}, webhookPort=${wecom.webhookPort > 0 ? wecom.webhookPort : 'disabled'})`
        : 'WeCom enabled but missing WECOM_CORP_ID / WECOM_AGENT_ID / WECOM_CORP_SECRET',
    }
  }
}

async function readWeComBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new Error('Payload too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}
