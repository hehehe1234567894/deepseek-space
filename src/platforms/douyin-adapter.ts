import type { BrowserManager } from '../browser/browser-manager.js'
import { createLogger } from '../logger.js'
import type { AppConfig, OutboundPayload, RoamFeedItem } from '../types.js'
import type {
  PlatformMeta,
  PublishPostResult,
  RoamBrowseResult,
  RoamInspectResult,
  RoamInteractResult,
  SendMessageResult,
  SocialPlatformAdapter,
} from './types.js'
import { parseUmo } from './umo.js'

const logger = createLogger('douyin-adapter')

export interface RawDouyinSnapshot {
  url: string
  title: string
  author: string
  likes?: string
  comments?: string
  favorites?: string
  topComments?: Array<{ author: string; text: string }>
}

export interface RawDouyinCard {
  href: string
  title: string
  author: string
  likes?: string
}

export function extractDouyinVideoId(url: string): string {
  const match = url.match(/\/video\/(\d+)/)
  return match?.[1] ?? url
}

export function parseDouyinVideoSnapshot(raw: RawDouyinSnapshot): RoamFeedItem {
  const cleanUrl = raw.url.split('?')[0] || raw.url
  const itemId = extractDouyinVideoId(cleanUrl)
  const cleanTitle = raw.title.replace(/\s+/g, ' ').trim()
  return {
    platform: 'douyin',
    itemId,
    url: cleanUrl,
    title: cleanTitle.slice(0, 80) || '抖音视频',
    author: raw.author.replace(/^@/, '').trim() || '抖音作者',
    summary: cleanTitle.slice(0, 240),
    stats: {
      likes: raw.likes,
      comments: raw.comments,
      favorites: raw.favorites,
    },
    topComments: raw.topComments,
  }
}

export function parseDouyinSearchCards(cards: RawDouyinCard[]): RoamFeedItem[] {
  const seen = new Set<string>()
  const items: RoamFeedItem[] = []
  for (const card of cards) {
    const normalizedUrl = card.href.startsWith('http')
      ? card.href.split('?')[0]!
      : `https://www.douyin.com${card.href.split('?')[0]}`
    const itemId = extractDouyinVideoId(normalizedUrl)
    if (!itemId || seen.has(itemId)) continue
    seen.add(itemId)
    const cleanTitle = card.title.replace(/\s+/g, ' ').trim()
    if (!cleanTitle) continue
    items.push({
      platform: 'douyin',
      itemId,
      url: normalizedUrl,
      title: cleanTitle.slice(0, 80),
      author: card.author.replace(/^@/, '').trim() || '抖音作者',
      summary: cleanTitle.slice(0, 220),
      stats: card.likes ? { likes: card.likes } : undefined,
    })
  }
  return items
}

export class DouyinAdapter implements SocialPlatformAdapter {
  readonly id = 'douyin' as const
  readonly meta: PlatformMeta = {
    id: 'douyin',
    displayName: '抖音 (Douyin)',
    supportsDirectMessage: true,
    supportsPublicPost: false,
    supportsRoam: true,
  }

  constructor(
    private readonly config: AppConfig,
    private readonly browserManager: BrowserManager,
  ) {}

  async start(): Promise<void> {
    // Browser-backed on demand
  }

  async stop(): Promise<void> {
    // Managed by BrowserManager
  }

  async browseFeed(opts: { tab?: string; limit?: number } = {}): Promise<RoamBrowseResult> {
    if (!this.config.platforms.douyin.enabled) {
      return { ok: false, platform: 'douyin', status: 'not_supported', items: [], error: 'Douyin adapter is disabled.' }
    }
    const count = Math.max(1, Math.min(8, opts.limit ?? 3))

    try {
      return await this.browserManager.withPage('douyin', async (page) => {
        await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_500)

        const challenge = await this.browserManager.detectChallenge(page, 'douyin')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'douyin',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            items: [],
            error: challenge.reason,
          }
        }

        const collected: RoamFeedItem[] = []
        for (let i = 0; i < count; i++) {
          const snapshot = await page.evaluate(() => {
            const titleEl = document.querySelector(
              '[data-e2e="video-desc"], .video-info-detail .title, [data-e2e="feed-active-video"] .desc',
            )
            const authorEl = document.querySelector(
              '[data-e2e="feed-video-nickname"], [data-e2e="video-author-name"], .account-name',
            )
            const likeEl = document.querySelector('[data-e2e="video-player-digg"] span, [data-e2e="video-player-digg"]')
            const commentEl = document.querySelector('[data-e2e="video-player-comment"] span, [data-e2e="video-player-comment"]')
            const linkEl = document.querySelector('a[href*="/video/"]') as HTMLAnchorElement | null
            return {
              url: linkEl?.href ?? window.location.href,
              title: (titleEl?.textContent ?? '').trim(),
              author: (authorEl?.textContent ?? '').trim(),
              likes: (likeEl?.textContent ?? '').trim() || undefined,
              comments: (commentEl?.textContent ?? '').trim() || undefined,
            }
          })

          if (snapshot.title || snapshot.author) {
            collected.push(parseDouyinVideoSnapshot(snapshot))
          }

          if (i < count - 1) {
            await page.keyboard.press('ArrowDown')
            await page.waitForTimeout(1_400)
            const nextChallenge = await this.browserManager.detectChallenge(page, 'douyin')
            if (nextChallenge.blocked) break
          }
        }

        return { ok: true, platform: 'douyin', status: 'ok', items: collected }
      })
    } catch (err) {
      logger.warn('Douyin browseFeed failed', err)
      return {
        ok: false,
        platform: 'douyin',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async search(keyword: string, limit = 6): Promise<RoamBrowseResult> {
    const bounded = Math.max(1, Math.min(12, limit))
    try {
      return await this.browserManager.withPage('douyin', async (page) => {
        await page.goto(`https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`, {
          waitUntil: 'domcontentloaded',
        })
        await page.waitForTimeout(2_500)
        const challenge = await this.browserManager.detectChallenge(page, 'douyin')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'douyin',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            items: [],
            error: challenge.reason,
          }
        }

        const rawCards = await page.evaluate((maxCards) => {
          const links = Array.from(document.querySelectorAll('a[href*="/video/"]'))
          return links.slice(0, maxCards * 2).map((el) => {
            const container = el.closest('li, [data-e2e="scroll-list"] > div, div') ?? el
            const authorEl = container.querySelector('[data-e2e="search-card-author-name"], .author-card-user-name')
            const likeEl = container.querySelector('[data-e2e="search-card-like-count"], .like-count')
            return {
              href: (el as HTMLAnchorElement).getAttribute('href') ?? '',
              title: (el.textContent ?? container.textContent ?? '').trim(),
              author: (authorEl?.textContent ?? '').trim(),
              likes: (likeEl?.textContent ?? '').trim() || undefined,
            }
          })
        }, bounded)

        return {
          ok: true,
          platform: 'douyin',
          status: 'ok',
          items: parseDouyinSearchCards(rawCards).slice(0, bounded),
        }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'douyin',
        status: 'error',
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async inspectItem(targetUrl: string): Promise<RoamInspectResult> {
    const url = targetUrl.startsWith('http')
      ? targetUrl
      : `https://www.douyin.com/video/${encodeURIComponent(targetUrl)}`
    try {
      return await this.browserManager.withPage('douyin', async (page) => {
        await page.goto(url, { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_500)
        const challenge = await this.browserManager.detectChallenge(page, 'douyin')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'douyin',
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            error: challenge.reason,
          }
        }

        const snapshot = await page.evaluate(() => {
          const titleEl = document.querySelector('[data-e2e="video-desc"], h1')
          const authorEl = document.querySelector('[data-e2e="user-info"] [data-e2e="video-author-name"], .account-name')
          const likeEl = document.querySelector('[data-e2e="video-player-digg"]')
          const commentEl = document.querySelector('[data-e2e="video-player-comment"]')
          const collectEl = document.querySelector('[data-e2e="video-player-collect"]')
          const commentNodes = Array.from(document.querySelectorAll('[data-e2e="comment-item"]')).slice(0, 5)
          const topComments = commentNodes.map((node) => ({
            author: (node.querySelector('[data-e2e="comment-user-name"], a')?.textContent ?? '网友').trim(),
            text: (node.querySelector('[data-e2e="comment-content"], p, span')?.textContent ?? '').trim().slice(0, 160),
          }))
          return {
            url: window.location.href,
            title: (titleEl?.textContent ?? '').trim(),
            author: (authorEl?.textContent ?? '').trim(),
            likes: (likeEl?.textContent ?? '').trim() || undefined,
            comments: (commentEl?.textContent ?? '').trim() || undefined,
            favorites: (collectEl?.textContent ?? '').trim() || undefined,
            topComments,
          }
        })

        return {
          ok: true,
          platform: 'douyin',
          status: 'ok',
          item: parseDouyinVideoSnapshot(snapshot),
        }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'douyin',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async interact(
    targetUrl: string,
    action: string,
    opts?: { commentText?: string },
  ): Promise<RoamInteractResult> {
    const url = targetUrl.startsWith('http')
      ? targetUrl
      : `https://www.douyin.com/video/${encodeURIComponent(targetUrl)}`

    try {
      return await this.browserManager.withPage('douyin', async (page) => {
        await page.goto(url, { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_200)
        const challenge = await this.browserManager.detectChallenge(page, 'douyin')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'douyin',
            action,
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            error: challenge.reason,
          }
        }

        if (action === 'like') {
          const btn = page.locator('[data-e2e="video-player-digg"]').first()
          await btn.click()
          await page.waitForTimeout(600)
          return { ok: true, platform: 'douyin', action, status: 'ok', detail: `已点赞 ${url}` }
        }

        if (action === 'bookmark') {
          const btn = page.locator('[data-e2e="video-player-collect"]').first()
          await btn.click()
          await page.waitForTimeout(600)
          return { ok: true, platform: 'douyin', action, status: 'ok', detail: `已收藏 ${url}` }
        }

        if (action === 'comment') {
          const text = opts?.commentText?.trim()
          if (!text) {
            return { ok: false, platform: 'douyin', action, status: 'error', error: '评论内容不能为空。' }
          }
          const input = page.locator('[data-e2e="comment-input"] [contenteditable="true"], .DraftEditor-root [contenteditable="true"]').first()
          await input.click()
          await page.keyboard.type(text, { delay: 35 })
          await page.keyboard.press('Enter')
          await page.waitForTimeout(1_000)
          return { ok: true, platform: 'douyin', action, status: 'ok', detail: `已在抖音视频下评论: ${text}` }
        }

        return { ok: false, platform: 'douyin', action, status: 'not_supported', error: `不支持的抖音操作: ${action}` }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'douyin',
        action,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async publishPost(): Promise<PublishPostResult> {
    return {
      ok: false,
      platform: 'douyin',
      status: 'not_supported',
      error: '抖音网页版纯文本动态不支持直接发布，可改为发视频评论或给主人发抖音私信。',
    }
  }

  async sendMessage(umo: string, payload: OutboundPayload): Promise<SendMessageResult> {
    const { targetId } = parseUmo(umo)
    try {
      return await this.browserManager.withPage('douyin', async (page) => {
        await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2_000)
        const challenge = await this.browserManager.detectChallenge(page, 'douyin')
        if (challenge.blocked) {
          return {
            ok: false,
            platform: 'douyin',
            umo,
            status: challenge.kind === 'none' ? 'error' : challenge.kind,
            error: challenge.reason,
          }
        }

        const msgBtn = page.locator('[data-e2e="im-entry"], button:has-text("私信"), a:has-text("私信")').first()
        if ((await msgBtn.count()) === 0) {
          return {
            ok: false,
            platform: 'douyin',
            umo,
            status: 'login_required',
            error: '未找到抖音私信入口，可能尚未登录。请运行 npm run login -- douyin。',
          }
        }
        await msgBtn.click()
        await page.waitForTimeout(1_200)

        const targetContact = page.locator(`text=${targetId}`).first()
        if ((await targetContact.count()) === 0) {
          return {
            ok: false,
            platform: 'douyin',
            umo,
            status: 'error',
            error: `在抖音私信列表未找到联系人 "${targetId}"，请确认 owner.channels.douyinName 设置正确且双方有过私信记录。`,
          }
        }
        await targetContact.click()
        await page.waitForTimeout(800)

        const editor = page.locator('[contenteditable="true"], textarea').last()
        await editor.click()
        await page.keyboard.type(payload.text, { delay: 25 })
        await page.keyboard.press('Enter')
        await page.waitForTimeout(1_000)

        return { ok: true, platform: 'douyin', umo, status: 'sent' }
      })
    } catch (err) {
      return {
        ok: false,
        platform: 'douyin',
        umo,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async checkStatus(): Promise<{ ready: boolean; detail: string }> {
    const hasProfile = this.browserManager.hasProfileData('douyin')
    return {
      ready: this.config.platforms.douyin.enabled && hasProfile,
      detail: hasProfile ? 'browser profile present' : 'no login profile yet (run npm run login -- douyin)',
    }
  }
}
