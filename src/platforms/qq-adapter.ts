import WebSocket from 'ws'
import type { BrowserManager } from '../browser/browser-manager.js'
import { createLogger } from '../logger.js'
import type { AppConfig, InboundSocialEvent, OutboundPayload } from '../types.js'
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
  private stopped = true
  private reconnectTimer: NodeJS.Timeout | null = null
  private onInbound?: InboundMessageHandler
  private officialToken: { value: string; expiresAtMs: number } | null = null
  private msgSeq = 1

  constructor(
    private readonly config: AppConfig,
    private readonly deps: QQAdapterDeps = {},
  ) {
    this.meta.supportsStickers = config.platforms.qq.mode === 'onebot_v11'
    this.fetchFn = deps.fetchFn ?? fetch
    this.WebSocketCtor = deps.WebSocketCtor ?? WebSocket
    this.listenInbound = deps.listenInbound ?? true
  }

  async start(onInbound?: InboundMessageHandler): Promise<void> {
    this.onInbound = onInbound
    this.stopped = false
    if (!this.config.platforms.qq.enabled) return

    if (
      this.listenInbound &&
      this.config.platforms.qq.mode === 'onebot_v11' &&
      this.config.platforms.qq.onebotWsUrl
    ) {
      this.connectOneBotWs()
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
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
        this.reconnectTimer = setTimeout(() => this.connectOneBotWs(), 5_000)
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

    // Strictly handle private messages only — never process group chats
    if (payload.post_type !== 'message' || payload.message_type !== 'private') {
      return
    }

    const senderId = String(
      payload.user_id ?? (payload.sender as Record<string, unknown> | undefined)?.user_id ?? '',
    )
    if (!senderId) return

    const expectedOwner = this.config.owner.channels.qq.trim()
    if (expectedOwner && senderId !== expectedOwner) {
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
      ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
      ...(quotedText ? { quotedText } : {}),
      text: finalText,
      imageUrls: parsed.imageUrls,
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

  async sendTyping(umo: string): Promise<void> {
    if (this.config.platforms.qq.mode !== 'onebot_v11') return
    const { targetId } = parseUmo(umo)
    const { onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    if (!onebotHttpUrl) return

    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (onebotAccessToken) headers.Authorization = `Bearer ${onebotAccessToken}`

    await this.fetchFn(`${onebotHttpUrl.replace(/\/$/, '')}/set_input_status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: Number(targetId) || targetId, event_type: 1 }),
      signal: AbortSignal.timeout(500),
    }).catch(() => undefined)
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

  private async sendOneBotPrivateMessage(
    umo: string,
    targetId: string,
    payload: OutboundPayload,
  ): Promise<SendMessageResult> {
    const { onebotHttpUrl, onebotAccessToken } = this.config.platforms.qq
    const image = payload.stickerMedia ?? payload.imageUrl
    const message = image
      ? [
          ...(payload.text ? [{ type: 'text', data: { text: payload.text } }] : []),
          { type: 'image', data: { file: image } },
        ]
      : payload.text

    const userId: string | number = /^\d+$/.test(targetId) ? Number(targetId) : targetId
    const params = { user_id: userId, message, ...(!image ? { auto_escape: true } : {}) }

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
        })
        const json = (await res.json().catch(() => ({}))) as {
          status?: string
          retcode?: number
          data?: { message_id?: number | string }
          message?: string
        }
        if (!res.ok || (json.retcode !== undefined && json.retcode !== 0) || (json.status && json.status !== 'ok')) {
          return {
            ok: false,
            platform: 'qq',
            umo,
            status: 'error',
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
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          action: 'send_private_msg',
          params,
        }),
      )
      return { ok: true, platform: 'qq', umo, status: 'sent' }
    }

    return {
      ok: false,
      platform: 'qq',
      umo,
      status: 'not_configured',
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
      const ready = Boolean(qq.onebotHttpUrl || qq.onebotWsUrl)
      return {
        ready,
        detail: ready
          ? `OneBot v11 (ws=${qq.onebotWsUrl || 'disabled'}, http=${qq.onebotHttpUrl || 'disabled'})`
          : 'OneBot v11 not configured (set ONEBOT_WS_URL / ONEBOT_HTTP_URL)',
      }
    }
    return {
      ready: Boolean(qq.officialAppId && qq.officialClientSecret),
      detail: 'QQ Official v2',
    }
  }
}

export function parseOneBotMessage(
  message: unknown,
  rawFallback = '',
): { text: string; imageUrls: string[]; replyToMessageId?: string } {
  const imageUrls: string[] = []
  let replyToMessageId: string | undefined
  if (Array.isArray(message)) {
    const textParts: string[] = []
    for (const seg of message) {
      if (!seg || typeof seg !== 'object') continue
      const item = seg as { type?: string; data?: Record<string, unknown> }
      if (item.type === 'text' && typeof item.data?.text === 'string') {
        textParts.push(item.data.text)
      } else if (item.type === 'image') {
        const url = item.data?.url ?? item.data?.file
        if (typeof url === 'string' && url) imageUrls.push(url)
      } else if (item.type === 'reply' && item.data?.id !== undefined) {
        replyToMessageId = String(item.data.id).trim()
      } else if (item.type === 'json') {
        const cardText = extractOneBotJsonCard(item.data?.data)
        if (cardText) textParts.push(cardText)
      }
    }
    return { text: textParts.join(' ').replace(/\s+/g, ' ').trim(), imageUrls, ...(replyToMessageId ? { replyToMessageId } : {}) }
  }

  const rawText = typeof message === 'string' ? message : rawFallback
  const cqImageRe = /\[CQ:image,[^\]]*(?:url|file)=([^,\]]+)[^\]]*\]/g
  let match: RegExpExecArray | null
  while ((match = cqImageRe.exec(rawText)) !== null) {
    if (match[1]) imageUrls.push(match[1])
  }
  replyToMessageId = rawText.match(/\[CQ:reply,[^\]]*id=([^,\]]+)[^\]]*\]/)?.[1]?.trim()
  const stripped = rawText.replace(/\[CQ:[^\]]+\]/g, '').trim()
  return { text: stripped, imageUrls, ...(replyToMessageId ? { replyToMessageId } : {}) }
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
