import crypto, { randomUUID } from 'node:crypto'
import http from 'node:http'
import WebSocket, { WebSocketServer } from 'ws'
import type { BrowserManager } from '../browser/browser-manager.js'
import { isWav, MAX_VOICE_BYTES, readLimitedResponse } from '../life/speech.js'
import { createLogger } from '../logger.js'
import type { AppConfig, HealthAlert, InboundSocialEvent, OutboundPayload } from '../types.js'
import type {
  InboundMessageHandler,
  PlatformMeta,
  PublishPostResult,
  RoamBrowseResult,
  RoamInteractResult,
  SendMessageResult,
  SocialPlatformAdapter,
} from './types.js'
import { formatUmo, parseUmo } from './umo.js'

const logger = createLogger('qq-adapter')

export interface QQAdapterDeps {
  browserManager?: BrowserManager
  fetchFn?: typeof fetch
  WebSocketCtor?: typeof WebSocket
  listenInbound?: boolean
  onHealthAlert?: (alert: HealthAlert) => void
  bindOfficialOwner?: (text: string, openid: string) => boolean
}

export class QQAdapter implements SocialPlatformAdapter {
  readonly id = 'qq' as const
  readonly meta: PlatformMeta = {
    id: 'qq',
    displayName: 'QQ / QQ空间',
    supportsDirectMessage: true,
    supportsPublicPost: true,
    supportsRoam: true,
  }

  private readonly fetchFn: typeof fetch
  private readonly WebSocketCtor: typeof WebSocket
  private readonly listenInbound: boolean
  private ws: WebSocket | null = null
  private reverseWss: WebSocketServer | null = null
  private readonly pendingOneBotRequests = new Map<string, (payload?: Record<string, unknown>) => void>()
  private readonly reverseClients = new Set<WebSocket>()
  private officialWebhookServer: http.Server | null = null
  private readonly lastOfficialInboundByOpenid = new Map<
    string,
    { msgId: string; receivedAtMs: number }
  >()
  private stopped = true
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectAttempts = 0
  private disconnectAlertSent = false
  private onInbound?: InboundMessageHandler
  private officialToken: { value: string; expiresAtMs: number } | null = null
  private msgSeq = 1

  constructor(
    private readonly config: AppConfig,
    private readonly deps: QQAdapterDeps = {},
  ) {
    this.meta.supportsStickers = config.platforms.qq.mode === 'onebot_v11'
    this.meta.supportsVoice = config.platforms.qq.mode === 'onebot_v11'
    this.fetchFn = deps.fetchFn ?? fetch
    this.WebSocketCtor = deps.WebSocketCtor ?? WebSocket
    this.listenInbound = deps.listenInbound ?? true
  }

  async start(onInbound?: InboundMessageHandler): Promise<void> {
    this.onInbound = onInbound
    this.stopped = false
    const qq = this.config.platforms.qq
    if (!qq.enabled) return

    if (this.listenInbound && qq.mode === 'onebot_v11') {
      if (qq.onebotWsUrl) {
        this.connectOneBotWs()
      }
      if ((qq.onebotReverseWsPort ?? 0) > 0) {
        await this.startReverseWsServer()
      }
    }

    if (this.listenInbound && qq.mode === 'official_v2' && (qq.officialWebhookPort ?? 0) > 0) {
      await this.startOfficialWebhookServer()
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const settle of this.pendingOneBotRequests.values()) settle()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const ws = this.ws
      this.ws = null
      ws.removeAllListeners()
      ws.on('error', () => undefined)
      try {
        if (ws.readyState === this.WebSocketCtor.CONNECTING) {
          ws.terminate()
        } else if (ws.readyState === this.WebSocketCtor.OPEN) {
          ws.close()
        }
      } catch {
        // Ignore teardown errors on already-closing sockets
      }
    }
    for (const client of Array.from(this.reverseClients)) {
      this.reverseClients.delete(client)
      client.removeAllListeners()
      client.on('error', () => undefined)
      try {
        client.terminate()
      } catch {
        // Ignore socket teardown error
      }
    }
    if (this.reverseWss) {
      const wss = this.reverseWss
      this.reverseWss = null
      await new Promise<void>((resolve) => {
        wss.close(() => resolve())
      })
    }
    if (this.officialWebhookServer) {
      const srv = this.officialWebhookServer
      this.officialWebhookServer = null
      await new Promise<void>((resolve) => {
        srv.closeAllConnections?.()
        srv.close(() => resolve())
      })
    }
  }

  private getOpenReverseClient(): WebSocket | null {
    for (const client of this.reverseClients) {
      if (client.readyState === WebSocket.OPEN) {
        return client
      }
    }
    return null
  }

  async startReverseWsServer(
    port: number = this.config.platforms.qq.onebotReverseWsPort ?? 0,
    host: string = this.config.platforms.qq.onebotReverseWsHost ?? '127.0.0.1',
    wsPath: string = this.config.platforms.qq.onebotReverseWsPath ?? '/onebot/v11/ws',
  ): Promise<{ host: string; port: number; path: string }> {
    const expectedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`
    const wss = new WebSocketServer({ host, port })

    await new Promise<void>((resolve, reject) => {
      wss.once('error', reject)
      wss.once('listening', () => {
        wss.off('error', reject)
        resolve()
      })
    })

    wss.on('error', (err) => {
      logger.warn('OneBot Reverse WS server error', err)
    })

    wss.on('connection', (client, req) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (urlObj.pathname !== expectedPath && urlObj.pathname !== '/') {
        client.close(1008, 'Invalid OneBot Reverse WS path')
        return
      }
      const token = this.config.platforms.qq.onebotAccessToken.trim()
      if (token) {
        const bearerOk = req.headers.authorization === `Bearer ${token}`
        const queryOk = urlObj.searchParams.get('access_token') === token
        if (!bearerOk && !queryOk) {
          client.close(1008, 'Unauthorized')
          return
        }
      }

      this.reverseClients.add(client)
      logger.info(`Accepted OneBot v11 Reverse WS client on ${urlObj.pathname}`)

      client.on('message', (data) => {
        void this.handleOneBotFrame(data.toString())
      })
      client.on('error', (err) => {
        logger.warn('OneBot Reverse WS client error', err)
      })
      client.on('close', () => {
        this.reverseClients.delete(client)
      })
    })

    this.reverseWss = wss
    const addr = wss.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : port
    logger.info(`OneBot v11 Reverse WS listening on ws://${host}:${actualPort}${expectedPath}`)
    return { host, port: actualPort, path: expectedPath }
  }

  async startOfficialWebhookServer(
    port: number = this.config.platforms.qq.officialWebhookPort ?? 0,
    host: string = this.config.platforms.qq.officialWebhookHost ?? '127.0.0.1',
    webhookPath: string = this.config.platforms.qq.officialWebhookPath ?? '/qq/webhook',
  ): Promise<{ host: string; port: number; url: string }> {
    const expectedPath = webhookPath.startsWith('/') ? webhookPath : `/${webhookPath}`
    const srv = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (
        (req.method ?? 'GET').toUpperCase() !== 'POST' ||
        (urlObj.pathname !== expectedPath && urlObj.pathname !== '/')
      ) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Not found' }))
        return
      }

      try {
        const rawBody = await readRawBody(req, 262_144)
        const payload = JSON.parse(rawBody) as Record<string, unknown>
        const secret = this.config.platforms.qq.officialClientSecret.trim()

        // Official Bot v2 Webhook URL validation handshake (op = 13)
        if (payload.op === 13) {
          const d = payload.d as { plain_token?: string; event_ts?: string } | undefined
          if (!secret || !d?.plain_token || !d?.event_ts) {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'Missing secret or validation token' }))
            return
          }
          const signature = signOfficialValidation(secret, String(d.event_ts), String(d.plain_token))
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ plain_token: d.plain_token, signature }))
          return
        }

        const sigHeader = String(req.headers['x-signature-ed25519'] ?? '')
        const tsHeader = String(req.headers['x-signature-timestamp'] ?? '')
        if (!secret || !verifyOfficialWebhookSignature(secret, tsHeader, rawBody, sigHeader)) {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'Invalid Ed25519 signature' }))
          return
        }
        if (payload.t === 'C2C_MESSAGE_CREATE') {
          await this.handleOfficialV2Event(payload, true)
        }

        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ op: 12 }))
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        )
      }
    })

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(port, host, () => {
        srv.off('error', reject)
        resolve()
      })
    })

    this.officialWebhookServer = srv
    const addr = srv.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : port
    const urlHost = host === '0.0.0.0' ? '127.0.0.1' : host
    const url = `http://${urlHost}:${actualPort}${expectedPath}`
    logger.info(`QQ Official v2 Webhook listening on ${url}`)
    return { host, port: actualPort, url }
  }

  private connectOneBotWs(): void {
    if (this.stopped) return
    const { onebotWsUrl, onebotAccessToken } = this.config.platforms.qq
    const headers: Record<string, string> = {}
    if (onebotAccessToken) {
      headers.Authorization = `Bearer ${onebotAccessToken}`
    }

    const ws = new this.WebSocketCtor(onebotWsUrl, { headers })
    this.ws = ws

    ws.on('open', () => {
      this.reconnectAttempts = 0
      this.disconnectAlertSent = false
      logger.info(`Connected to OneBot v11 WS: ${onebotWsUrl}`)
    })

    ws.on('message', (data) => {
      void this.handleOneBotFrame(data.toString())
    })

    ws.on('error', (err) => {
      logger.warn('OneBot WS error', err)
    })

    ws.on('close', () => {
      this.ws = null
      if (!this.stopped) {
        this.reconnectAttempts++
        const backoffMs = Math.min(60_000, 5_000 * 2 ** Math.min(4, this.reconnectAttempts - 1))
        if (this.reconnectAttempts >= 3 && !this.disconnectAlertSent) {
          this.disconnectAlertSent = true
          this.deps.onHealthAlert?.({
            platform: 'qq',
            code: 'onebot_ws_disconnected',
            message: `OneBot v11 WebSocket 已连续重连失败 ${this.reconnectAttempts} 次，请检查 NapCat/Lagrange 运行状态。`,
            at: new Date().toISOString(),
          })
        }
        this.reconnectTimer = setTimeout(() => this.connectOneBotWs(), backoffMs)
      }
    })
  }

  async handleOneBotFrame(raw: string): Promise<void> {
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }

    if (typeof payload.echo === 'string') {
      this.pendingOneBotRequests.get(payload.echo)?.(payload)
      return
    }

    // Handle private poke notices — strictly reject group pokes
    if (
      payload.post_type === 'notice' &&
      payload.notice_type === 'notify' &&
      payload.sub_type === 'poke'
    ) {
      if (payload.group_id !== undefined && payload.group_id !== null) return
      const senderId = String(payload.user_id ?? '')
      const selfId = payload.self_id !== undefined ? String(payload.self_id) : ''
      const targetId = payload.target_id !== undefined ? String(payload.target_id) : ''
      if (!senderId || (selfId && senderId === selfId)) return
      if (selfId && targetId && targetId !== selfId) return

      const expectedOwner = this.config.owner.channels.qq.trim()
      if (!expectedOwner || senderId !== expectedOwner) {
        logger.debug(`Ignoring poke from non-owner QQ user: ${senderId}`)
        return
      }

      const event: InboundSocialEvent = {
        platform: 'qq',
        umo: formatUmo('qq', 'private', senderId),
        senderId,
        eventKind: 'poke',
        text: '[戳了戳你]',
        imageUrls: [],
        receivedAt: new Date().toISOString(),
      }
      if (this.onInbound) {
        await this.onInbound(event)
      }
      return
    }

    // Strictly handle private messages only — never process group chats
    if (payload.post_type !== 'message' || payload.message_type !== 'private') {
      return
    }

    const senderId = String(
      payload.user_id ?? (payload.sender as Record<string, unknown> | undefined)?.user_id ?? '',
    )
    if (!senderId) return

    const expectedOwner = this.config.owner.channels.qq.trim()
    if (!expectedOwner || senderId !== expectedOwner) {
      logger.debug(`Ignoring private message from non-owner QQ user: ${senderId}`)
      return
    }

    const parsed = parseOneBotMessage(
      payload.message,
      typeof payload.raw_message === 'string' ? payload.raw_message : '',
    )
    if (!parsed.text && parsed.imageUrls.length === 0 && !parsed.replyToMessageId) return

    const finalText = parsed.text || (parsed.imageUrls.length > 0 ? '[图片消息]' : '[引用回复]')
    const quotedText = parsed.replyToMessageId
      ? await this.fetchOneBotQuotedMessage(parsed.replyToMessageId, senderId, String(payload.self_id ?? ''))
      : null

    const senderObj = payload.sender as Record<string, unknown> | undefined
    const event: InboundSocialEvent = {
      platform: 'qq',
      umo: formatUmo('qq', 'private', senderId),
      senderId,
      senderName: typeof senderObj?.nickname === 'string' ? senderObj.nickname : undefined,
      eventKind: 'message',
      ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
      ...(quotedText ? { quotedText } : {}),
      text: finalText,
      ...(parsed.authoredText !== undefined ? { authoredText: parsed.authoredText } : {}),
      imageUrls: parsed.imageUrls,
      ...(parsed.stickerImageUrls ? { stickerImageUrls: parsed.stickerImageUrls } : {}),
      ...(parsed.voiceMessage ? { voiceMessage: true, voiceFileIds: parsed.voiceFileIds } : {}),
      rawId: payload.message_id !== undefined ? String(payload.message_id) : undefined,
      receivedAt: new Date().toISOString(),
    }

    if (this.onInbound) {
      await this.onInbound(event)
    }
  }

  private async fetchOneBotQuotedMessage(messageId: string, ownerId: string, botId: string): Promise<string | null> {
    const { onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    if (!onebotHttpUrl) return null

    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (onebotAccessToken) headers.Authorization = `Bearer ${onebotAccessToken}`

    try {
      const res = await this.fetchFn(`${onebotHttpUrl.replace(/\/$/, '')}/get_msg`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message_id: /^\d+$/.test(messageId) ? Number(messageId) : messageId }),
        signal: AbortSignal.timeout(1500),
      })
      if (!res.ok) return null
      const json = (await res.json()) as {
        data?: {
          message_type?: string
          sender?: { user_id?: string | number }
          target_id?: string | number
          peer_id?: string | number
          message?: unknown
          raw_message?: string
        }
      }
      if (json.data?.message_type !== 'private') return null
      const sender = String(json.data.sender?.user_id ?? '')
      const peer = String(json.data.peer_id ?? json.data.target_id ?? '')
      if (sender !== ownerId && !(botId && sender === botId && peer === ownerId)) return null
      const quoted = parseOneBotMessage(
        json.data.message,
        typeof json.data.raw_message === 'string' ? json.data.raw_message : '',
      )
      const snippet = quoted.text.trim()
      return snippet ? snippet.slice(0, 120) : null
    } catch {
      return null
    }
  }

  /**
   * Handles incoming QQ Official Bot v2 webhook/gateway C2C private message events.
   */
  async handleOfficialV2Event(payload: Record<string, unknown>, signatureVerified = false): Promise<boolean> {
    if (payload.t && payload.t !== 'C2C_MESSAGE_CREATE') {
      return false
    }
    const d = (payload.d as Record<string, unknown> | undefined) ?? payload
    const author = d.author as Record<string, unknown> | undefined
    const senderId = String(author?.user_openid ?? author?.id ?? '')
    if (!senderId) return false

    const content = typeof d.content === 'string' ? d.content.trim() : ''
    if (/^绑定\s+[a-f0-9]{24}$/i.test(content)) {
      if (signatureVerified && payload.t === 'C2C_MESSAGE_CREATE' && typeof author?.user_openid === 'string' &&
          this.deps.bindOfficialOwner?.(content, author.user_openid)) {
        this.config.owner.channels.qq = author.user_openid
        logger.info('QQ official owner paired')
        return true
      }
      return false
    }

    const expectedOwner = this.config.owner.channels.qq.trim()
    if (!expectedOwner || senderId !== expectedOwner) {
      logger.debug('Ignoring Official v2 C2C message from non-owner')
      return false
    }

    const attachments = Array.isArray(d.attachments)
      ? (d.attachments as Array<Record<string, unknown>>)
      : []
    const imageUrls = attachments
      .filter(
        (att) =>
          typeof att.url === 'string' &&
          att.url.trim().length > 0 &&
          (!att.content_type || String(att.content_type).startsWith('image')),
      )
      .map((att) => String(att.url).trim())

    if (!content && imageUrls.length === 0) return false

    if (d.id !== undefined) {
      this.lastOfficialInboundByOpenid.set(senderId, {
        msgId: String(d.id),
        receivedAtMs: Date.now(),
      })
    }

    const event: InboundSocialEvent = {
      platform: 'qq',
      umo: formatUmo('qq', 'private', senderId),
      senderId,
      eventKind: 'message',
      text: content || '[图片消息]',
      imageUrls,
      rawId: d.id !== undefined ? String(d.id) : undefined,
      receivedAt: typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString(),
    }

    if (this.onInbound) {
      await this.onInbound(event)
    }
    return true
  }

  async sendTyping(umo: string): Promise<void> {
    if (this.config.platforms.qq.mode !== 'onebot_v11') return
    const { targetId } = parseUmo(umo)
    const { onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    const userId: string | number = /^\d+$/.test(targetId) ? Number(targetId) : targetId

    if (onebotHttpUrl) {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (onebotAccessToken) headers.Authorization = `Bearer ${onebotAccessToken}`

      await this.fetchFn(`${onebotHttpUrl.replace(/\/$/, '')}/set_input_status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ user_id: userId, event_type: 1 }),
        signal: AbortSignal.timeout(500),
      }).catch(() => undefined)
      return
    }

    const outboundWs =
      this.ws && this.ws.readyState === WebSocket.OPEN ? this.ws : this.getOpenReverseClient()
    if (outboundWs) {
      outboundWs.send(
        JSON.stringify({
          action: 'set_input_status',
          params: { user_id: userId, event_type: 1 },
        }),
      )
    }
  }

  async sendMessage(umo: string, payload: OutboundPayload): Promise<SendMessageResult> {
    const { targetId } = parseUmo(umo)
    const qqCfg = this.config.platforms.qq
    if (!qqCfg.enabled) {
      return { ok: false, platform: 'qq', umo, status: 'not_configured', error: 'QQ adapter is disabled.' }
    }

    if (qqCfg.mode === 'official_v2') {
      return this.sendOfficialV2Message(umo, targetId, payload.text)
    }

    return this.sendOneBotPrivateMessage(umo, targetId, payload)
  }

  private oneBotSocket(): WebSocket | undefined | null {
    return this.ws?.readyState === WebSocket.OPEN ? this.ws : this.getOpenReverseClient()
  }

  private requestOneBot(
    socket: WebSocket, action: string, params: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    const echo = randomUUID()
    return new Promise((resolve) => {
      const settle = (reply?: Record<string, unknown>) => {
        clearTimeout(timer)
        this.pendingOneBotRequests.delete(echo)
        resolve(reply)
      }
      const timer = setTimeout(settle, 6_000)
      this.pendingOneBotRequests.set(echo, settle)
      try {
        socket.send(JSON.stringify({ action, params, echo }), (error) => {
          if (error) settle()
        })
      } catch {
        settle()
      }
    })
  }

  async readVoice(file: string): Promise<Buffer | undefined> {
    const { mode, onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    if (mode !== 'onebot_v11' || !/^[A-Za-z0-9_+.-]{1,250}={0,2}$/.test(file) || file.includes('..')) return undefined
    const params = { file, out_format: 'wav' }
    const maxEncodedBytes = Math.ceil(MAX_VOICE_BYTES / 3) * 4
    try {
      const socket = this.oneBotSocket()
      let reply: Record<string, unknown> | undefined
      if (socket) {
        reply = await this.requestOneBot(socket, 'get_record', params)
      } else if (onebotHttpUrl) {
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (onebotAccessToken) headers.Authorization = 'Bearer ' + onebotAccessToken
        const response = await this.fetchFn(onebotHttpUrl.replace(/\/$/, '') + '/get_record', {
          method: 'POST', headers, body: JSON.stringify(params), redirect: 'error', signal: AbortSignal.timeout(6_000),
        })
        const body = await readLimitedResponse(response, maxEncodedBytes + 8192)
        if (body) reply = JSON.parse(body.toString())
      }
      if (!reply || (reply.retcode !== 0 && reply.status !== 'ok')) return undefined
      const encoded = (reply.data as { base64?: unknown } | undefined)?.base64
      if (typeof encoded !== 'string' || encoded.length > maxEncodedBytes) return undefined
      const bytes = Buffer.from(encoded, 'base64')
      return bytes.length <= MAX_VOICE_BYTES && isWav(bytes) ? bytes : undefined
    } catch {
      return undefined
    }
  }

  private async sendOneBotPrivateMessage(
    umo: string,
    targetId: string,
    payload: OutboundPayload,
  ): Promise<SendMessageResult> {
    const { onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    const image = payload.stickerMedia ?? payload.imageUrl
    const voice = payload.voiceMedia
    const message = voice
      ? [{ type: 'record', data: { file: voice } }]
      : image
      ? [
          ...(payload.text ? [{ type: 'text', data: { text: payload.text } }] : []),
          { type: 'image', data: { file: image } },
        ]
      : payload.text

    const userId: string | number = /^\d+$/.test(targetId) ? Number(targetId) : targetId
    const params = { user_id: userId, message, ...(!image && !voice ? { auto_escape: true } : {}) }

    if (onebotHttpUrl) {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (onebotAccessToken) {
        headers.Authorization = `Bearer ${onebotAccessToken}`
      }
      try {
        const res = await this.fetchFn(`${onebotHttpUrl.replace(/\/$/, '')}/send_private_msg`, {
          method: 'POST',
          headers,
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(6000),
        })
        const json = (await res.json().catch(() => ({}))) as {
          status?: string
          retcode?: number
          data?: { message_id?: number | string }
          message?: string
        }
        const rejected = json.status !== 'async' && json.retcode !== 1 &&
          (json.status === 'failed' || (typeof json.retcode === 'number' && json.retcode >= 100))
        if (!res.ok || rejected || json.status === 'async' || json.retcode === 1 || (json.status !== 'ok' && json.retcode !== 0)) {
          return {
            ok: false,
            platform: 'qq',
            umo,
            status: 'error',
            certainty: rejected ? 'not_sent' : 'unknown',
            error: `OneBot HTTP error (${res.status}): ${json.message ?? JSON.stringify(json)}`,
          }
        }
        return {
          ok: true,
          platform: 'qq',
          umo,
          status: 'sent',
          messageId: json.data?.message_id !== undefined ? String(json.data.message_id) : undefined,
        }
      } catch (err) {
        // A lost HTTP response cannot tell us whether OneBot already delivered the message.
        return {
          ok: false,
          platform: 'qq',
          umo,
          status: 'error',
          certainty: 'unknown',
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }

    const outboundWs = this.oneBotSocket()
    if (outboundWs) {
      if (!payload.requireAcknowledgement) {
        outboundWs.send(JSON.stringify({ action: 'send_private_msg', params }))
        return { ok: true, platform: 'qq', umo, status: 'sent' }
      }

      const reply = await this.requestOneBot(outboundWs, 'send_private_msg', params)
      const status = reply?.status
      const retcode = reply?.retcode
      const rejected = status !== 'async' && retcode !== 1 &&
        (status === 'failed' || (typeof retcode === 'number' && retcode >= 100))
      if (!rejected && status !== 'async' && retcode !== 1 && (retcode === 0 || status === 'ok')) {
        const messageId = (reply?.data as { message_id?: number | string } | undefined)?.message_id
        return { ok: true, platform: 'qq', umo, status: 'sent',
          ...(messageId !== undefined ? { messageId: String(messageId) } : {}) }
      }
      return { ok: false, platform: 'qq', umo, status: 'error',
        certainty: rejected ? 'not_sent' : 'unknown',
        error: rejected ? 'OneBot rejected the message.' : 'OneBot did not acknowledge the message.' }
    }

    return {
      ok: false,
      platform: 'qq',
      umo,
      status: 'not_configured',
      certainty: 'not_sent',
      error: 'Neither OneBot HTTP endpoint nor open WS connection is available.',
    }
  }

  private async getOfficialAccessToken(): Promise<string> {
    const now = Date.now()
    if (this.officialToken && now < this.officialToken.expiresAtMs - 60_000) {
      return this.officialToken.value
    }
    const { officialAppId, officialClientSecret } = this.config.platforms.qq
    if (!officialAppId || !officialClientSecret) {
      throw new Error('QQ official_v2 requires officialAppId and officialClientSecret.')
    }
    const res = await this.fetchFn('https://bots.qq.com/app/getAppAccessToken', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: officialAppId, clientSecret: officialClientSecret }),
    })
    if (!res.ok) {
      throw new Error(`QQ official token request failed with ${res.status}`)
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number | string }
    if (!json.access_token) {
      throw new Error('QQ official token response missing access_token')
    }
    const expiresSec = Number(json.expires_in ?? 7200)
    this.officialToken = {
      value: json.access_token,
      expiresAtMs: now + expiresSec * 1_000,
    }
    return this.officialToken.value
  }

  private async sendOfficialV2Message(
    umo: string,
    openid: string,
    text: string,
  ): Promise<SendMessageResult> {
    try {
      const token = await this.getOfficialAccessToken()
      const apiBase = this.config.platforms.qq.officialApiBase.replace(/\/$/, '')
      const recentInbound = this.lastOfficialInboundByOpenid.get(openid)
      const passiveMsgId =
        recentInbound && Date.now() - recentInbound.receivedAtMs < 4.5 * 60_000
          ? recentInbound.msgId
          : undefined

      const res = await this.fetchFn(`${apiBase}/v2/users/${encodeURIComponent(openid)}/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `QQBot ${token}`,
        },
        body: JSON.stringify({
          content: text,
          msg_type: 0,
          msg_seq: this.msgSeq++,
          ...(passiveMsgId ? { msg_id: passiveMsgId } : {}),
        }),
      })
      if (!res.ok) {
        const body = await res.text()
        return {
          ok: false,
          platform: 'qq',
          umo,
          status: 'error',
          error: `QQ Official v2 send failed (${res.status}): ${body}`,
        }
      }
      const data = (await res.json().catch(() => ({}))) as { id?: string }
      return { ok: true, platform: 'qq', umo, status: 'sent', messageId: data.id }
    } catch (err) {
      return {
        ok: false,
        platform: 'qq',
        umo,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async browseFeed(opts: { tab?: string; limit?: number } = {}): Promise<RoamBrowseResult> {
    if (!this.config.platforms.qq.enableQzoneBrowser || !this.deps.browserManager) {
      return {
        ok: false,
        platform: 'qq',
        status: 'not_supported',
        items: [],
        error: 'QZone browser roaming is disabled or BrowserManager unavailable.',
      }
    }
    const limit = Math.max(1, Math.min(15, opts.limit ?? 6))
    const bm = this.deps.browserManager

    try {
      return await bm.withPage('qq', async (page) => {
        await page.goto('https://user.qzone.qq.com/', { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_000)
        const challenge = await bm.detectChallenge(page, 'qq')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'qq',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            items: [],
            error: challenge.reason,
          }
        }

        const rawItems = await page.evaluate((maxCount) => {
          const nodes = Array.from(document.querySelectorAll('#feed_friend_list li.f-single, .f-single'))
          return nodes.slice(0, maxCount).map((el, idx) => {
            const author = (el.querySelector('.f-name, .user-info a')?.textContent ?? 'QQ好友').trim()
            const text = (el.querySelector('.f-info, .f-ct-txt')?.textContent ?? '').trim()
            const id = el.getAttribute('id') ?? `qzone-${Date.now()}-${idx}`
            return {
              itemId: id,
              url: 'https://user.qzone.qq.com/',
              title: text.slice(0, 60) || `${author} 的空间动态`,
              author,
              summary: text.slice(0, 260),
            }
          })
        }, limit)

        return {
          ok: true,
          platform: 'qq',
          status: 'ok',
          items: rawItems.map((item) => ({ platform: 'qq' as const, ...item })),
        }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'qq',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async publishPost(content: string): Promise<PublishPostResult> {
    if (!this.config.platforms.qq.enableQzoneBrowser || !this.deps.browserManager) {
      return {
        ok: false,
        platform: 'qq',
        status: 'not_supported',
        error: 'QZone browser posting is disabled or BrowserManager unavailable.',
      }
    }
    const bm = this.deps.browserManager
    try {
      return await bm.withPage('qq', async (page) => {
        await page.goto('https://user.qzone.qq.com/', { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_000)
        const challenge = await bm.detectChallenge(page, 'qq')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'qq',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            error: challenge.reason,
          }
        }

        const editor = page.locator('#QM_Mood_Poster_Inner .textinput, [contenteditable="true"]').first()
        if ((await editor.count()) === 0) {
          return {
            ok: false,
            platform: 'qq',
            status: 'login_required',
            error: '未找到 QQ 空间说说输入框，可能尚未登录或页面结构已变化。请运行 npm run login -- qq。',
          }
        }
        await editor.click()
        await editor.fill(content).catch(async () => {
          await page.keyboard.type(content, { delay: 30 })
        })
        const submitBtn = page.locator('#QM_Mood_Poster_Inner .btn-post, .op-btn-pub').first()
        if ((await submitBtn.count()) === 0) {
          return {
            ok: false,
            platform: 'qq',
            status: 'error',
            error: '未找到 QQ 空间发表按钮。',
          }
        }
        await submitBtn.click()
        await page.waitForTimeout(1_500)
        return {
          ok: true,
          platform: 'qq',
          status: 'published',
          url: 'https://user.qzone.qq.com/',
        }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'qq',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async interact(target: string, action: string): Promise<RoamInteractResult> {
    return {
      ok: false,
      platform: 'qq',
      action,
      status: 'not_supported',
      error: `QQ/QZone interactive action ${action} on ${target} is not supported yet.`,
    }
  }

  async checkStatus(): Promise<{ ready: boolean; detail: string }> {
    const qq = this.config.platforms.qq
    if (!qq.enabled) return { ready: false, detail: 'disabled' }
    if (qq.mode === 'onebot_v11') {
      const reversePort = qq.onebotReverseWsPort ?? 0
      const ready = Boolean(qq.onebotHttpUrl || qq.onebotWsUrl || reversePort > 0)
      return {
        ready,
        detail: ready
          ? `OneBot v11 (ws=${qq.onebotWsUrl || 'disabled'}, reverseWs=${reversePort > 0 ? reversePort : 'disabled'}, http=${qq.onebotHttpUrl || 'disabled'})`
          : 'OneBot v11 not configured (set ONEBOT_WS_URL / ONEBOT_HTTP_URL or reverse WS port)',
      }
    }
    const hookPort = qq.officialWebhookPort ?? 0
    return {
      ready: Boolean(qq.officialAppId && qq.officialClientSecret),
      detail: `QQ Official v2 (webhook=${hookPort > 0 ? hookPort : 'disabled'})`,
    }
  }
}

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

export function deriveOfficialEd25519Keys(clientSecret: string): {
  privateKey: crypto.KeyObject
  publicKey: crypto.KeyObject
} {
  if (!clientSecret) {
    throw new Error('QQ officialClientSecret is required.')
  }
  let repeated = clientSecret
  while (Buffer.byteLength(repeated, 'utf8') < 32) {
    repeated += clientSecret
  }
  const seed = Buffer.from(repeated, 'utf8').subarray(0, 32)
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const publicKey = crypto.createPublicKey(privateKey)
  return { privateKey, publicKey }
}

export function signOfficialValidation(
  clientSecret: string,
  eventTs: string,
  plainToken: string,
): string {
  const { privateKey } = deriveOfficialEd25519Keys(clientSecret)
  const msg = Buffer.from(`${eventTs}${plainToken}`, 'utf8')
  return crypto.sign(null, msg, privateKey).toString('hex')
}

export function verifyOfficialWebhookSignature(
  clientSecret: string,
  timestamp: string,
  rawBody: string,
  signatureHex: string,
): boolean {
  if (!clientSecret || !timestamp || !signatureHex) return false
  try {
    const sig = Buffer.from(signatureHex, 'hex')
    if (sig.length !== 64) return false
    const { publicKey } = deriveOfficialEd25519Keys(clientSecret)
    const msg = Buffer.from(`${timestamp}${rawBody}`, 'utf8')
    return crypto.verify(null, msg, publicKey, sig)
  } catch {
    return false
  }
}

async function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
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

const QQ_FACE_NAMES: Record<string, string> = {
  '0': '惊讶',
  '1': '撇嘴',
  '2': '色',
  '5': '流泪',
  '9': '大哭',
  '10': '尴尬',
  '12': '调皮',
  '13': '呲牙',
  '14': '微笑',
  '15': '难过',
  '20': '偷笑',
  '21': '可爱',
  '23': '傲慢',
  '26': '惊恐',
  '27': '流汗',
  '28': '憨笑',
  '32': '疑问',
  '33': '嘘',
  '34': '晕',
  '37': '敲打',
  '38': '再见',
  '49': '拥抱',
  '50': '委屈',
  '66': '爱心',
  '74': '太阳',
  '75': '月亮',
  '76': '点赞',
  '79': '握手',
  '99': '鼓掌',
  '111': '可怜',
  '124': 'OK',
  '178': '斜眼笑',
  '179': 'doge',
  '181': '戳一戳',
  '182': '笑哭',
  '264': '捂脸',
  '277': '汪汪',
  '281': '无眼笑',
  '285': '摸鱼',
  '297': '拜谢',
  '314': '仔细分析',
  '317': '菜汪',
  '318': '崇拜',
  '319': '比心',
  '320': '庆祝',
  '326': '生气',
}

function formatQqFace(faceId: string): string {
  const id = faceId.trim()
  const label = QQ_FACE_NAMES[id]
  return label ? `[表情:${label}]` : `[QQ表情#${id}]`
}

export function parseOneBotMessage(
  message: unknown,
  rawFallback = '',
): {
  text: string; imageUrls: string[]; stickerImageUrls?: string[]; replyToMessageId?: string; authoredText?: string
  voiceMessage?: boolean; voiceFileIds?: string[]
} {
  const imageUrls: string[] = []
  const stickerImageUrls: string[] = []
  const voiceFileIds: string[] = []
  let voiceMessage = false
  let replyToMessageId: string | undefined

  if (Array.isArray(message)) {
    const textParts: string[] = []
    const authoredParts: string[] = []
    for (const seg of message) {
      if (!seg || typeof seg !== 'object') continue
      const item = seg as { type?: string; data?: Record<string, unknown> }
      if (item.type === 'text' && typeof item.data?.text === 'string') {
        textParts.push(item.data.text)
        authoredParts.push(item.data.text)
      } else if (item.type === 'image') {
        const url = item.data?.url ?? item.data?.file
        if (typeof url === 'string' && url) imageUrls.push(url)
        const summary = typeof item.data?.summary === 'string' ? item.data.summary.trim() : ''
        if (summary && summary !== '[图片]') {
          textParts.push(summary)
        }
      } else if (item.type === 'mface') {
        const url = item.data?.url
        if (typeof url === 'string' && url) {
          imageUrls.push(url)
          stickerImageUrls.push(url)
        }
        const summary = typeof item.data?.summary === 'string' ? item.data.summary.trim() : ''
        textParts.push('[表情包: ' + (summary.slice(0, 80) || '市场表情') + ']')
      } else if (item.type === 'face') {
        const faceId = item.data?.id !== undefined ? String(item.data.id) : ''
        if (faceId) textParts.push(formatQqFace(faceId))
      } else if (item.type === 'reply') {
        const refId = item.data?.id !== undefined ? String(item.data.id).trim() : ''
        if (refId) replyToMessageId = refId
      } else if (item.type === 'record') {
        voiceMessage = true
        const asrText = typeof item.data?.text === 'string' ? item.data.text.trim() : ''
        const file = item.data?.file_id ?? item.data?.file
        if (!asrText && typeof file === 'string') voiceFileIds.push(file)
        textParts.push(asrText ? `[语音消息: ${asrText}]` : '[语音消息]')
      } else if (item.type === 'forward') {
        textParts.push('[合并转发消息]')
      } else if (item.type === 'file') {
        const fileName =
          (typeof item.data?.name === 'string' && item.data.name.trim()) ||
          (typeof item.data?.file === 'string' && item.data.file.trim()) ||
          '未命名文件'
        textParts.push(`[文件: ${fileName}]`)
      } else if (item.type === 'video') {
        textParts.push('[视频消息]')
      } else if (item.type === 'json') {
        const cardText = extractOneBotJsonCard(item.data?.data)
        if (cardText) textParts.push(cardText)
      }
    }
    const text = textParts.join(' ').replace(/\s+/g, ' ').trim()
    const authoredText = authoredParts.join(' ').replace(/\s+/g, ' ').trim()
    return {
      text,
      ...(authoredText !== text ? { authoredText } : {}),
      imageUrls,
      ...(stickerImageUrls.length ? { stickerImageUrls } : {}),
      ...(voiceMessage ? { voiceMessage: true } : {}),
      ...(voiceFileIds.length ? { voiceFileIds } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    }
  }

  const rawText = typeof message === 'string' ? message : rawFallback
  const cqImageRe = /\[CQ:image,[^\]]*(?:url|file)=([^,\]]+)[^\]]*\]/g
  let match: RegExpExecArray | null
  while ((match = cqImageRe.exec(rawText)) !== null) {
    if (match[1]) imageUrls.push(match[1])
  }

  const replyMatch = rawText.match(/\[CQ:reply,[^\]]*id=([^,\]]+)[^\]]*\]/)
  if (replyMatch?.[1]) {
    replyToMessageId = replyMatch[1].trim()
  }

  const normalized = rawText
    .replace(/\[CQ:face,[^\]]*id=([^,\]]+)[^\]]*\]/g, (_m, id: string) => formatQqFace(id))
    .replace(/\[CQ:mface,([^\]]*)\]/g, (_m, fields: string) => {
      const url = fields.match(/(?:^|,)url=([^,]*)/)?.[1]
      if (url) {
        imageUrls.push(url)
        stickerImageUrls.push(url)
      }
      const summary = fields.match(/(?:^|,)summary=([^,]*)/)?.[1]?.trim().slice(0, 80)
      return '[表情包: ' + (summary || '市场表情') + ']'
    })
    .replace(/\[CQ:record,([^\]]*)\]/g, (_m, fields: string) => {
      voiceMessage = true
      const file = fields.match(/(?:^|,)file=([^,]*)/)?.[1]
      if (file) voiceFileIds.push(file)
      return '[语音消息]'
    })
    .replace(/\[CQ:forward,[^\]]*\]/g, '[合并转发消息]')
    .replace(/\[CQ:video,[^\]]*\]/g, '[视频消息]')
    .replace(/\[CQ:[^\]]+\]/g, '')
    .trim()

  return {
    text: normalized,
    imageUrls,
    ...(stickerImageUrls.length ? { stickerImageUrls } : {}),
    ...(voiceMessage ? { voiceMessage: true } : {}),
    ...(voiceFileIds.length ? { voiceFileIds } : {}),
    ...(replyToMessageId ? { replyToMessageId } : {}),
  }
}

function extractOneBotJsonCard(raw: unknown): string | null {
  let obj: Record<string, unknown> | null = null
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return null
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>
  }
  if (!obj) return null

  const meta = (obj.meta as Record<string, Record<string, unknown>> | undefined) ?? {}
  const detail = meta.detail_1 ?? meta.news ?? {}
  const title =
    (typeof detail.desc === 'string' && detail.desc) ||
    (typeof detail.title === 'string' && detail.title) ||
    (typeof obj.prompt === 'string' && obj.prompt) ||
    ''
  const url =
    (typeof detail.qqdocurl === 'string' && detail.qqdocurl) ||
    (typeof detail.jumpUrl === 'string' && detail.jumpUrl) ||
    ''
  const summary = [title.trim(), url.trim()].filter(Boolean).join(' ')
  return summary ? `[分享卡片] ${summary}` : null
}
