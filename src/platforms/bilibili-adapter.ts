import { randomUUID } from 'node:crypto'
import type { BrowserManager } from '../browser/browser-manager.js'
import { createLogger } from '../logger.js'
import type {
  AppConfig,
  HealthAlert,
  InboundSocialEvent,
  OutboundPayload,
  RoamFeedItem,
} from '../types.js'
import { WbiKeyCache, signWbiParams } from './bilibili-wbi.js'
import type {
  InboundMessageHandler,
  PlatformMeta,
  PublishPostResult,
  RoamBrowseResult,
  RoamInspectResult,
  RoamInteractResult,
  SendMessageResult,
  SocialPlatformAdapter,
} from './types.js'
import { formatUmo, parseUmo } from './umo.js'

const logger = createLogger('bilibili-adapter')

const BILI_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  referer: 'https://www.bilibili.com/',
}

export interface BilibiliAuthCookies {
  sessdata: string
  biliJct: string
  dedeUserId: string
  cookieHeader: string
}

export interface BilibiliAdapterDeps {
  browserManager?: BrowserManager
  fetchFn?: typeof fetch
  listenInbound?: boolean
  onHealthAlert?: (alert: HealthAlert) => void
}

export function extractBvid(input: string): string | null {
  const match = input.match(/BV[0-9A-Za-z]{10}/)
  return match ? match[0] : null
}

function stripHtmlTags(input: string): string {
  return input.replace(/<[^>]+>/g, '').trim()
}

export class BilibiliAdapter implements SocialPlatformAdapter {
  readonly id = 'bilibili' as const
  readonly meta: PlatformMeta = {
    id: 'bilibili',
    displayName: 'B站 (Bilibili)',
    supportsDirectMessage: true,
    supportsPublicPost: true,
    supportsRoam: true,
  }

  private readonly fetchFn: typeof fetch
  private readonly wbiCache: WbiKeyCache
  private readonly listenInbound: boolean
  private readonly devId = randomUUID().toUpperCase()
  private onInbound?: InboundMessageHandler
  private pollTimer: NodeJS.Timeout | null = null
  private lastSeenSeqno: number | null = null
  private stopped = true
  private cachedBuvid: { value: string; fetchedAtMs: number } | null = null
  private lastBuvidAttemptMs = 0
  private lastAuthAlertMs = 0

  constructor(
    private readonly config: AppConfig,
    private readonly deps: BilibiliAdapterDeps = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch
    this.wbiCache = new WbiKeyCache(this.fetchFn)
    this.listenInbound = deps.listenInbound ?? false
  }

  private maybeEmitAuthAlert(code: number | undefined): void {
    if (code !== -101) return
    const now = Date.now()
    if (now - this.lastAuthAlertMs < 60 * 60_000) return
    this.lastAuthAlertMs = now
    this.deps.onHealthAlert?.({
      platform: 'bilibili',
      code: 'bilibili_cookie_expired',
      message: 'B站登录态已过期 (-101)，请运行 npm run login -- bilibili 重新扫码。',
      at: new Date(now).toISOString(),
    })
  }

  private async buildWbiUrl(
    baseUrl: string,
    params: Record<string, string | number>,
    cookieHeader?: string,
  ): Promise<string> {
    const headers: Record<string, string> = { ...BILI_HEADERS }
    if (cookieHeader) headers.cookie = cookieHeader
    const keys = await this.wbiCache.getKeys(headers)
    if (keys) {
      return `${baseUrl}?${signWbiParams(params, keys.imgKey, keys.subKey)}`
    }
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    return `${baseUrl}?${qs.toString()}`
  }

  async start(onInbound?: InboundMessageHandler): Promise<void> {
    this.onInbound = onInbound
    this.stopped = false
    const pollSeconds = this.config.platforms.bilibili.pollInboundSeconds ?? 60
    const ownerUid = this.config.owner.channels.bilibiliUid.trim()
    if (!this.listenInbound || pollSeconds <= 0 || !ownerUid) {
      return
    }

    await this.pollInboundMessages({ baselineOnly: true }).catch(() => undefined)
    if (this.stopped) return

    if (this.pollTimer) {
      clearInterval(this.pollTimer)
    }
    this.pollTimer = setInterval(() => {
      void this.pollInboundMessages().catch((err) => {
        logger.warn('Bilibili inbound poll failed', err)
      })
    }, pollSeconds * 1_000)
    this.pollTimer.unref?.()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  async ensureBuvidCookies(existingCookieHeader?: string): Promise<string | undefined> {
    if (existingCookieHeader?.includes('buvid3=')) return existingCookieHeader

    const appendSuffix = (suffix: string): string =>
      existingCookieHeader ? `${existingCookieHeader}; ${suffix}` : suffix

    const now = Date.now()
    if (this.cachedBuvid && now - this.cachedBuvid.fetchedAtMs < 60 * 60_000) {
      return appendSuffix(this.cachedBuvid.value)
    }
    if (now - this.lastBuvidAttemptMs < 5 * 60_000) {
      return existingCookieHeader
    }
    this.lastBuvidAttemptMs = now

    try {
      const headers: Record<string, string> = { ...BILI_HEADERS }
      if (existingCookieHeader) headers.cookie = existingCookieHeader
      const res = await this.fetchFn('https://api.bilibili.com/x/frontend/finger/spi', {
        headers,
      })
      if (!res.ok) return existingCookieHeader
      const json = (await res.json()) as {
        code?: number
        data?: { b_3?: string; b_4?: string }
      }
      if (json.code !== 0 || !json.data?.b_3) return existingCookieHeader
      const parts = [`buvid3=${json.data.b_3}`]
      if (json.data.b_4) parts.push(`buvid4=${json.data.b_4}`)
      const suffix = parts.join('; ')
      this.cachedBuvid = { value: suffix, fetchedAtMs: now }
      return appendSuffix(suffix)
    } catch {
      return existingCookieHeader
    }
  }

  async resolveAuthCookies(): Promise<BilibiliAuthCookies | null> {
    const cfg = this.config.platforms.bilibili
    if (cfg.sessdata && cfg.biliJct) {
      const parts = [`SESSDATA=${cfg.sessdata}`, `bili_jct=${cfg.biliJct}`]
      if (cfg.dedeUserId) parts.push(`DedeUserID=${cfg.dedeUserId}`)
      const enriched = (await this.ensureBuvidCookies(parts.join('; '))) ?? parts.join('; ')
      return {
        sessdata: cfg.sessdata,
        biliJct: cfg.biliJct,
        dedeUserId: cfg.dedeUserId,
        cookieHeader: enriched,
      }
    }

    if (this.deps.browserManager?.hasProfileData('bilibili')) {
      const cookies = await this.deps.browserManager.getCookies('bilibili', [
        'https://www.bilibili.com',
        'https://api.bilibili.com',
        'https://api.vc.bilibili.com',
      ])
      const map = new Map(cookies.map((c) => [c.name, c.value]))
      const sessdata = map.get('SESSDATA') ?? ''
      const biliJct = map.get('bili_jct') ?? ''
      const dedeUserId = map.get('DedeUserID') ?? ''
      if (sessdata && biliJct) {
        const rawHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
        const enriched = (await this.ensureBuvidCookies(rawHeader)) ?? rawHeader
        return { sessdata, biliJct, dedeUserId, cookieHeader: enriched }
      }
    }

    return null
  }

  async pollInboundMessages(
    opts?: { baselineOnly?: boolean },
  ): Promise<InboundSocialEvent[]> {
    const ownerUid = this.config.owner.channels.bilibiliUid.trim()
    if (!ownerUid) return []

    const auth = await this.resolveAuthCookies().catch(() => null)
    if (!auth) return []

    try {
      const url = `https://api.vc.bilibili.com/svr_sync/v1/svr_sync/fetch_session_msgs?talker_id=${encodeURIComponent(ownerUid)}&session_type=1&size=10`
      const res = await this.fetchFn(url, {
        headers: {
          ...BILI_HEADERS,
          referer: 'https://message.bilibili.com/',
          cookie: auth.cookieHeader,
        },
      })
      if (!res.ok) return []

      const json = (await res.json()) as {
        code?: number
        data?: { messages?: Array<Record<string, unknown>> }
      }
      if (json.code !== 0) {
        this.maybeEmitAuthAlert(json.code)
        return []
      }

      const messages = [...(json.data?.messages ?? [])].sort(
        (a, b) => Number(a.msg_seqno ?? 0) - Number(b.msg_seqno ?? 0),
      )
      const maxSeqno = messages.reduce(
        (max, m) => Math.max(max, Number(m.msg_seqno ?? 0)),
        this.lastSeenSeqno ?? 0,
      )

      if (this.lastSeenSeqno === null || opts?.baselineOnly) {
        this.lastSeenSeqno = maxSeqno
        return []
      }

      const prevSeqno = this.lastSeenSeqno
      this.lastSeenSeqno = maxSeqno

      const incoming = messages.filter(
        (m) => Number(m.msg_seqno ?? 0) > prevSeqno && String(m.sender_uid ?? '') === ownerUid,
      )
      const events: InboundSocialEvent[] = []
      for (const msg of incoming) {
        const parsed = parseBiliDmContent(msg.msg_type, msg.content)
        if (!parsed.text && parsed.imageUrls.length === 0) continue

        const event: InboundSocialEvent = {
          platform: 'bilibili',
          umo: formatUmo('bilibili', 'private', ownerUid),
          senderId: ownerUid,
          eventKind: 'message',
          text: parsed.text || '[图片消息]',
          ...(Number(msg.msg_type ?? 1) !== 1 ? { authoredText: '' } : {}),
          imageUrls: parsed.imageUrls,
          rawId:
            msg.msg_key !== undefined
              ? String(msg.msg_key)
              : msg.msg_seqno !== undefined
                ? String(msg.msg_seqno)
                : undefined,
          receivedAt:
            typeof msg.timestamp === 'number'
              ? new Date(msg.timestamp * 1000).toISOString()
              : new Date().toISOString(),
        }
        events.push(event)
        if (this.onInbound) {
          await this.onInbound(event)
        }
      }
      return events
    } catch {
      return []
    }
  }

  private async biliGetJson(url: string, cookieHeader?: string): Promise<{ code: number; message?: string; data?: Record<string, unknown> }> {
    const headers: Record<string, string> = { ...BILI_HEADERS }
    if (cookieHeader) headers.cookie = cookieHeader
    const res = await this.fetchFn(url, { headers })
    if (!res.ok) {
      throw new Error(`Bilibili API HTTP ${res.status} on ${url}`)
    }
    return (await res.json()) as { code: number; message?: string; data?: Record<string, unknown> }
  }

  async browseFeed(opts: { tab?: string; limit?: number } = {}): Promise<RoamBrowseResult> {
    const tab = opts.tab ?? 'popular'
    const limit = Math.max(1, Math.min(20, opts.limit ?? 8))
    const auth = await this.resolveAuthCookies().catch(() => null)

    try {
      if (tab === 'following') {
        if (!auth) {
          return {
            ok: false,
            platform: 'bilibili',
            status: 'login_required',
            items: [],
            error: '查看B站关注动态需要登录态，请先运行 npm run login -- bilibili 扫码登录。',
          }
        }
        const json = await this.biliGetJson(
          'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video',
          auth.cookieHeader,
        )
        if (json.code !== 0) {
          this.maybeEmitAuthAlert(json.code)
          return {
            ok: false,
            platform: 'bilibili',
            status: json.code === -101 ? 'login_required' : 'error',
            items: [],
            error: `B站动态接口返回错误 (${json.code}): ${json.message ?? ''}`,
          }
        }
        const rawList = ((json.data?.items as Array<Record<string, unknown>> | undefined) ?? []).slice(0, limit)
        const items: RoamFeedItem[] = rawList.map((entry) => {
          const modules = (entry.modules as Record<string, Record<string, unknown>> | undefined) ?? {}
          const author = String(modules.module_author?.name ?? '未知UP主')
          const dynamicMajor = (modules.module_dynamic?.major as Record<string, Record<string, unknown>> | undefined) ?? {}
          const archive = dynamicMajor.archive ?? {}
          const bvid = String(archive.bvid ?? entry.id_str ?? '')
          const title = String(archive.title ?? '动态内容')
          const desc = String(archive.desc ?? '')
          return {
            platform: 'bilibili',
            itemId: bvid,
            url: bvid.startsWith('BV') ? `https://www.bilibili.com/video/${bvid}` : `https://t.bilibili.com/${String(entry.id_str ?? '')}`,
            title,
            author,
            summary: desc.slice(0, 220),
          }
        })
        return { ok: true, platform: 'bilibili', status: 'ok', items }
      }

      const apiUrl =
        tab === 'rcmd'
          ? await this.buildWbiUrl(
              'https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd',
              { ps: limit },
              auth?.cookieHeader,
            )
          : `https://api.bilibili.com/x/web-interface/popular?ps=${limit}&pn=1`

      const json = await this.biliGetJson(apiUrl, auth?.cookieHeader)
      if (json.code !== 0) {
        this.maybeEmitAuthAlert(json.code)
        return {
          ok: false,
          platform: 'bilibili',
          status: json.code === -101 ? 'login_required' : 'error',
          items: [],
          error: `B站推荐接口返回 (${json.code}): ${json.message ?? ''}`,
        }
      }

      const rawList = (
        (tab === 'rcmd' ? json.data?.item : json.data?.list) as Array<Record<string, unknown>> | undefined
      ) ?? []
      const items: RoamFeedItem[] = rawList.slice(0, limit).map(mapBiliVideoItem)
      return { ok: true, platform: 'bilibili', status: 'ok', items }
    } catch (err) {
      logger.warn('Bilibili browseFeed error', err)
      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async search(keyword: string, limit = 6): Promise<RoamBrowseResult> {
    const auth = await this.resolveAuthCookies().catch(() => null)
    const cookieHeader = await this.ensureBuvidCookies(auth?.cookieHeader)
    const boundedLimit = Math.max(1, Math.min(20, limit))
    try {
      const url = await this.buildWbiUrl(
        'https://api.bilibili.com/x/web-interface/wbi/search/type',
        { search_type: 'video', keyword, page_size: boundedLimit },
        cookieHeader,
      )
      const json = await this.biliGetJson(url, cookieHeader)
      if (json.code === 0 && Array.isArray(json.data?.result)) {
        const items: RoamFeedItem[] = (json.data.result as Array<Record<string, unknown>>)
          .slice(0, boundedLimit)
          .map((item) => {
            const bvid = String(item.bvid ?? '')
            return {
              platform: 'bilibili',
              itemId: bvid,
              url: `https://www.bilibili.com/video/${bvid}`,
              title: stripHtmlTags(String(item.title ?? '')),
              author: String(item.author ?? ''),
              summary: stripHtmlTags(String(item.description ?? '')).slice(0, 220),
              stats: {
                views: item.play as number | string | undefined,
                comments: item.review as number | string | undefined,
                favorites: item.favorites as number | string | undefined,
              },
            }
          })
        if (items.length > 0 || !this.deps.browserManager) {
          return { ok: true, platform: 'bilibili', status: 'ok', items }
        }
      }

      // Browser search fallback if Web API returns -412/-352 anti-bot code
      if (this.deps.browserManager) {
        return await this.searchViaBrowser(keyword, boundedLimit)
      }

      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        items: [],
        error: `B站搜索接口返回 (${json.code}): ${json.message ?? ''}`,
      }
    } catch (err) {
      if (this.deps.browserManager) {
        return await this.searchViaBrowser(keyword, boundedLimit)
      }
      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  private async searchViaBrowser(keyword: string, limit: number): Promise<RoamBrowseResult> {
    const bm = this.deps.browserManager!
    try {
      return await bm.withPage('bilibili', async (page) => {
        await page.goto(`https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`, {
          waitUntil: 'domcontentloaded',
        })
        await page.waitForTimeout(2_000)
        const challenge = await bm.detectChallenge(page, 'bilibili')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'bilibili',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            items: [],
            error: challenge.reason,
          }
        }
        const rawItems = await page.evaluate((maxCount) => {
          const cards = Array.from(document.querySelectorAll('.bili-video-card'))
          return cards.slice(0, maxCount).map((card) => {
            const linkEl = card.querySelector('a[href*="/video/"]') as HTMLAnchorElement | null
            const href = linkEl?.href ?? ''
            const bvidMatch = href.match(/BV[0-9A-Za-z]{10}/)
            const title = (card.querySelector('.bili-video-card__info--tit')?.textContent ?? '').trim()
            const author = (card.querySelector('.bili-video-card__info--author')?.textContent ?? '').trim()
            return {
              itemId: bvidMatch ? bvidMatch[0] : href,
              url: bvidMatch ? `https://www.bilibili.com/video/${bvidMatch[0]}` : href,
              title,
              author,
              summary: '',
            }
          })
        }, limit)

        return {
          ok: true,
          platform: 'bilibili',
          status: 'ok',
          items: rawItems
            .filter((item) => item.title && item.url)
            .map((item) => ({ platform: 'bilibili' as const, ...item })),
        }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async inspectItem(target: string): Promise<RoamInspectResult> {
    const bvid = extractBvid(target)
    if (!bvid) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'not_found',
        error: `无效的 B站视频 BV 号或链接: ${target}`,
      }
    }

    const auth = await this.resolveAuthCookies().catch(() => null)
    const cookieHeader = await this.ensureBuvidCookies(auth?.cookieHeader)
    try {
      const viewJson = await this.biliGetJson(
        `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
        cookieHeader,
      )
      if (viewJson.code !== 0 || !viewJson.data) {
        return {
          ok: false,
          platform: 'bilibili',
          status: viewJson.code === -404 ? 'not_found' : 'error',
          error: `获取视频详情失败 (${viewJson.code}): ${viewJson.message ?? ''}`,
        }
      }

      const data = viewJson.data
      const aid = Number(data.aid ?? 0)
      const pages = (data.pages as Array<{ cid?: number }> | undefined) ?? []
      const cid = Number(data.cid ?? pages[0]?.cid ?? 0)
      const stat = (data.stat as Record<string, unknown> | undefined) ?? {}
      const owner = (data.owner as Record<string, unknown> | undefined) ?? {}

      const topComments: Array<{ author: string; text: string }> = []
      if (aid > 0) {
        const replyUrl = await this.buildWbiUrl(
          'https://api.bilibili.com/x/v2/reply/wbi/main',
          { type: 1, oid: aid, mode: 3, ps: 5 },
          cookieHeader,
        )
        const replyJson = await this.biliGetJson(replyUrl, cookieHeader).catch(() => null)
        const replies = (replyJson?.data?.replies as Array<Record<string, unknown>> | undefined) ?? []
        for (const r of replies.slice(0, 5)) {
          const member = (r.member as Record<string, unknown> | undefined) ?? {}
          const content = (r.content as Record<string, unknown> | undefined) ?? {}
          if (typeof content.message === 'string') {
            topComments.push({
              author: String(member.uname ?? '热心网友'),
              text: content.message.slice(0, 180),
            })
          }
        }
      }

      const transcript =
        aid > 0 && cid > 0
          ? await this.fetchVideoSubtitle(bvid, cid, cookieHeader).catch(() => undefined)
          : undefined

      return {
        ok: true,
        platform: 'bilibili',
        status: 'ok',
        item: {
          platform: 'bilibili',
          itemId: bvid,
          url: `https://www.bilibili.com/video/${bvid}`,
          title: String(data.title ?? ''),
          author: String(owner.name ?? ''),
          summary: String(data.desc ?? '').slice(0, 320),
          ...(transcript ? { transcript } : {}),
          stats: {
            views: stat.view as number | undefined,
            likes: stat.like as number | undefined,
            comments: stat.reply as number | undefined,
            favorites: stat.favorite as number | undefined,
          },
          topComments,
        },
      }
    } catch (err) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  private async fetchVideoSubtitle(
    bvid: string,
    cid: number,
    cookieHeader?: string,
  ): Promise<string | undefined> {
    const playerUrl = await this.buildWbiUrl(
      'https://api.bilibili.com/x/player/wbi/v2',
      { bvid, cid },
      cookieHeader,
    )
    const playerJson = await this.biliGetJson(
      playerUrl,
      cookieHeader,
    )
    if (playerJson.code !== 0) return undefined
    const subtitleBlock = playerJson.data?.subtitle as
      | { subtitles?: Array<{ subtitle_url?: string }> }
      | undefined
    const rawSubUrl = subtitleBlock?.subtitles?.[0]?.subtitle_url
    if (!rawSubUrl) return undefined
    const subUrl = rawSubUrl.startsWith('//') ? `https:${rawSubUrl}` : rawSubUrl
    const res = await this.fetchFn(subUrl, { headers: BILI_HEADERS })
    if (!res.ok) return undefined
    const subData = (await res.json()) as { body?: Array<{ content?: string }> }
    const text = (subData.body ?? [])
      .map((line) => line.content?.trim())
      .filter((s): s is string => Boolean(s))
      .join(' ')
      .trim()
    return text ? text.slice(0, 1200) : undefined
  }

  async interact(
    target: string,
    action: string,
    opts?: { commentText?: string },
  ): Promise<RoamInteractResult> {
    const auth = await this.resolveAuthCookies()
    if (!auth) {
      return {
        ok: false,
        platform: 'bilibili',
        action,
        status: 'login_required',
        error: 'B站互动（点赞/投币/收藏/评论）需要登录态，请先运行 npm run login -- bilibili。',
      }
    }

    const bvid = extractBvid(target)
    if (!bvid) {
      return {
        ok: false,
        platform: 'bilibili',
        action,
        status: 'error',
        error: `无效的 BV 号或视频链接: ${target}`,
      }
    }

    const viewJson = await this.biliGetJson(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      auth.cookieHeader,
    )
    const aid = Number(viewJson.data?.aid ?? 0)
    if (!aid) {
      return {
        ok: false,
        platform: 'bilibili',
        action,
        status: 'error',
        error: `无法解析视频 aid (${bvid})`,
      }
    }

    if (action === 'like') {
      return this.postForm('https://api.bilibili.com/x/web-interface/archive/like', auth.cookieHeader, {
        aid: String(aid),
        like: '1',
        csrf: auth.biliJct,
      }, action, `已点赞 ${bvid}`)
    }

    if (action === 'coin') {
      return this.postForm('https://api.bilibili.com/x/web-interface/coin/add', auth.cookieHeader, {
        aid: String(aid),
        multiply: '1',
        select_like: '1',
        csrf: auth.biliJct,
      }, action, `已投币 ${bvid}`)
    }

    if (action === 'favorite') {
      if (!auth.dedeUserId) {
        return {
          ok: false,
          platform: 'bilibili',
          action,
          status: 'login_required',
          error: '收藏视频需要 DedeUserID Cookie。',
        }
      }
      const folders = await this.biliGetJson(
        `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${auth.dedeUserId}`,
        auth.cookieHeader,
      )
      const list = (folders.data?.list as Array<{ id?: number }> | undefined) ?? []
      const folderId = list[0]?.id
      if (!folderId) {
        return {
          ok: false,
          platform: 'bilibili',
          action,
          status: 'error',
          error: '未找到默认收藏夹。',
        }
      }
      return this.postForm('https://api.bilibili.com/x/v3/fav/resource/deal', auth.cookieHeader, {
        rid: String(aid),
        type: '2',
        add_media_ids: String(folderId),
        csrf: auth.biliJct,
      }, action, `已收藏 ${bvid}`)
    }

    if (action === 'comment') {
      const message = opts?.commentText?.trim()
      if (!message) {
        return {
          ok: false,
          platform: 'bilibili',
          action,
          status: 'error',
          error: '评论内容不能为空。',
        }
      }
      return this.postForm('https://api.bilibili.com/x/v2/reply/add', auth.cookieHeader, {
        type: '1',
        oid: String(aid),
        message,
        plat: '1',
        csrf: auth.biliJct,
      }, action, `已在 ${bvid} 下发表评论`)
    }

    return {
      ok: false,
      platform: 'bilibili',
      action,
      status: 'not_supported',
      error: `不支持的 B站操作: ${action}`,
    }
  }

  private async postForm(
    url: string,
    cookieHeader: string,
    params: Record<string, string>,
    action: string,
    successDetail: string,
  ): Promise<RoamInteractResult> {
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        ...BILI_HEADERS,
        'content-type': 'application/x-www-form-urlencoded',
        cookie: cookieHeader,
      },
      body: new URLSearchParams(params).toString(),
    })
    const json = (await res.json().catch(() => ({}))) as { code?: number; message?: string }
    if (!res.ok || json.code !== 0) {
      this.maybeEmitAuthAlert(json.code)
      return {
        ok: false,
        platform: 'bilibili',
        action,
        status: json.code === -101 ? 'login_required' : 'error',
        error: `B站操作失败 (${json.code ?? res.status}): ${json.message ?? ''}`,
      }
    }
    return { ok: true, platform: 'bilibili', action, status: 'ok', detail: successDetail }
  }

  async publishPost(content: string): Promise<PublishPostResult> {
    const auth = await this.resolveAuthCookies()
    if (!auth) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'login_required',
        error: '发布 B站动态需要登录态，请先运行 npm run login -- bilibili。',
      }
    }

    try {
      const res = await this.fetchFn(
        `https://api.bilibili.com/x/dynamic/feed/create/dyn?csrf=${encodeURIComponent(auth.biliJct)}`,
        {
          method: 'POST',
          headers: {
            ...BILI_HEADERS,
            'content-type': 'application/json',
            cookie: auth.cookieHeader,
          },
          body: JSON.stringify({
            dyn_req: {
              content: {
                contents: [{ raw_text: content, type: 1, biz_id: '' }],
              },
              scene: 1,
              meta: {
                app_meta: { from: 'create.dynamic.web', ua: BILI_HEADERS['user-agent'] },
              },
            },
          }),
        },
      )
      const json = (await res.json().catch(() => ({}))) as {
        code?: number
        message?: string
        data?: { dyn_id_str?: string; dyn_id?: number }
      }
      if (!res.ok || json.code !== 0) {
        this.maybeEmitAuthAlert(json.code)
        return {
          ok: false,
          platform: 'bilibili',
          status: json.code === -101 ? 'login_required' : 'error',
          error: `发布 B站动态失败 (${json.code ?? res.status}): ${json.message ?? ''}`,
        }
      }
      const postId = json.data?.dyn_id_str ?? (json.data?.dyn_id ? String(json.data.dyn_id) : undefined)
      return {
        ok: true,
        platform: 'bilibili',
        status: 'published',
        postId,
        url: postId ? `https://t.bilibili.com/${postId}` : 'https://t.bilibili.com/',
      }
    } catch (err) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async sendMessage(umo: string, payload: OutboundPayload): Promise<SendMessageResult> {
    const { targetId } = parseUmo(umo)
    const auth = await this.resolveAuthCookies()
    if (!auth || !auth.dedeUserId) {
      return {
        ok: false,
        platform: 'bilibili',
        umo,
        status: 'login_required',
        error: '发送 B站私信需要登录态 (SESSDATA, bili_jct, DedeUserID)，请先运行 npm run login -- bilibili。',
      }
    }

    const params = new URLSearchParams({
      'msg[sender_uid]': auth.dedeUserId,
      'msg[receiver_id]': targetId,
      'msg[receiver_type]': '1',
      'msg[msg_type]': '1',
      'msg[msg_status]': '0',
      'msg[content]': JSON.stringify({ content: payload.text }),
      'msg[timestamp]': String(Math.floor(Date.now() / 1000)),
      'msg[dev_id]': this.devId,
      csrf: auth.biliJct,
      csrf_token: auth.biliJct,
    })

    try {
      const res = await this.fetchFn('https://api.vc.bilibili.com/web_im/v1/web_im/send_msg', {
        method: 'POST',
        headers: {
          ...BILI_HEADERS,
          referer: 'https://message.bilibili.com/',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: auth.cookieHeader,
        },
        body: params.toString(),
      })
      const json = (await res.json().catch(() => ({}))) as {
        code?: number
        message?: string
        data?: { msg_key?: string | number }
      }
      if (!res.ok || json.code !== 0) {
        this.maybeEmitAuthAlert(json.code)
        return {
          ok: false,
          platform: 'bilibili',
          umo,
          status: json.code === -101 ? 'login_required' : 'error',
          error: `B站私信发送失败 (${json.code ?? res.status}): ${json.message ?? ''}`,
        }
      }
      return {
        ok: true,
        platform: 'bilibili',
        umo,
        status: 'sent',
        messageId: json.data?.msg_key !== undefined ? String(json.data.msg_key) : undefined,
      }
    } catch (err) {
      return {
        ok: false,
        platform: 'bilibili',
        umo,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async checkStatus(): Promise<{ ready: boolean; detail: string }> {
    const auth = await this.resolveAuthCookies().catch(() => null)
    return {
      ready: Boolean(auth),
      detail: auth ? `authenticated (uid=${auth.dedeUserId || 'unknown'})` : 'unauthenticated (read-only public API)',
    }
  }
}

function parseBiliDmContent(
  rawType: unknown,
  rawContent: unknown,
): { text: string; imageUrls: string[] } {
  const msgType = Number(rawType ?? 1)
  let obj: Record<string, unknown> = {}
  if (typeof rawContent === 'string') {
    try {
      obj = JSON.parse(rawContent) as Record<string, unknown>
    } catch {
      return { text: rawContent.trim(), imageUrls: [] }
    }
  } else if (rawContent && typeof rawContent === 'object') {
    obj = rawContent as Record<string, unknown>
  }

  if (msgType === 2) {
    const url = typeof obj.url === 'string' ? obj.url.trim() : ''
    return {
      text: '[图片消息]',
      imageUrls: url ? [url] : [],
    }
  }

  if (msgType === 7) {
    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    const url = typeof obj.url === 'string' ? obj.url.trim() : ''
    const summary = [title, url].filter(Boolean).join(' ')
    return {
      text: summary ? `[B站分享] ${summary}` : '[B站分享]',
      imageUrls: [],
    }
  }

  const text =
    (typeof obj.content === 'string' && obj.content.trim()) ||
    (typeof obj.title === 'string' && obj.title.trim()) ||
    ''
  return { text, imageUrls: [] }
}

function mapBiliVideoItem(item: Record<string, unknown>): RoamFeedItem {
  const bvid = String(item.bvid ?? '')
  const owner = (item.owner as Record<string, unknown> | undefined) ?? {}
  const stat = (item.stat as Record<string, unknown> | undefined) ?? {}
  return {
    platform: 'bilibili',
    itemId: bvid,
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : String(item.uri ?? ''),
    title: String(item.title ?? ''),
    author: String(owner.name ?? ''),
    summary: String(item.desc ?? item.rcmd_reason ?? '').slice(0, 220),
    stats: {
      views: stat.view as number | undefined,
      likes: stat.like as number | undefined,
      comments: stat.reply as number | undefined,
      favorites: stat.favorite as number | undefined,
    },
  }
}
