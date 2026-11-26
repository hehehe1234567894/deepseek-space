import { normalizeDeliveryText, planDeliverySteps, type ReplyPace } from '../life/rhythm-engine.js'
import { createLogger } from '../logger.js'
import type { LivingStore } from '../storage/living-store.js'
import type {
  AppConfig,
  OutboundPayload,
  PlatformId,
  RhythmConfig,
} from '../types.js'
import { resolveStickerMedia } from './sticker-media.js'
import { resolveOwnerUmo } from './umo.js'
import type {
  InboundMessageHandler,
  PublishPostResult,
  RoamBrowseResult,
  RoamInspectResult,
  RoamInteractResult,
  SendMessageResult,
  SocialPlatformAdapter,
} from './types.js'

const logger = createLogger('social-hub')

export class SocialHub {
  private readonly adapters = new Map<PlatformId, SocialPlatformAdapter>()
  private readonly sleepFn: (ms: number) => Promise<void>

  constructor(
    private readonly config: AppConfig,
    private readonly store: LivingStore,
    sleepFn?: (ms: number) => Promise<void>,
  ) {
    this.sleepFn = sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  register(adapter: SocialPlatformAdapter): void {
    this.adapters.set(adapter.id, adapter)
  }

  getAdapter(platform: PlatformId): SocialPlatformAdapter | undefined {
    return this.adapters.get(platform)
  }

  listAdapters(): SocialPlatformAdapter[] {
    return Array.from(this.adapters.values())
  }

  async startAll(onInbound?: InboundMessageHandler): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.start(onInbound)
      logger.info(`Started platform adapter: ${adapter.id}`)
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      Array.from(this.adapters.values()).map(async (adapter) => {
        await adapter.stop().catch((err) => {
          logger.warn(`Failed stopping adapter ${adapter.id}`, err)
        })
      }),
    )
  }

  async sendToOwner(
    platform: PlatformId,
    payload: OutboundPayload,
    explicitUmo?: string,
    opts?: {
      skipRhythm?: boolean
      rhythmOverride?: RhythmConfig
      timing?: { elapsedMs: number; pace?: ReplyPace }
      isActive?: () => boolean
    },
  ): Promise<SendMessageResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter) {
      return {
        ok: false,
        platform,
        umo: explicitUmo ?? `${platform}:private:unknown`,
        status: 'not_configured',
        error: `Platform adapter ${platform} is not registered or disabled.`,
      }
    }

    const umo = explicitUmo ?? resolveOwnerUmo(platform, this.config.owner.channels)
    if (!umo) {
      return {
        ok: false,
        platform,
        umo: `${platform}:private:unconfigured`,
        status: 'not_configured',
        error: `Owner channel for ${platform} is not configured in config.yaml (owner.channels).`,
      }
    }

    const { text, link, stickerId, stickerMedia: _stickerMedia, ...message } = payload
    const bodyText = normalizeDeliveryText(text)
    const combinedText = [bodyText, link].filter(Boolean).join('\n')
    const stickerSource = stickerId && adapter.meta.supportsStickers && Object.hasOwn(this.config.stickers ?? {}, stickerId)
      ? this.config.stickers?.[stickerId]
      : undefined
    const fallback = '这次发不了表情包。'
    const record = (content: string, media: string[]) => {
      this.store.recordSocialMessage({ platform, umo, direction: 'outbound', senderId: 'self', content, media })
      this.store.recordContact(platform)
    }
    const active = () => opts?.isActive?.() ?? true
    const unsent: SendMessageResult = { ok: false, platform, umo, status: 'error', error: 'No message delivered.' }
    if (!active()) return unsent

    if (this.config.outbox.observeMode) {
      const content = combinedText || (stickerSource || message.imageUrl ? '' : stickerId ? fallback : '')
      if (!content && !stickerSource && !message.imageUrl) return unsent
      logger.info(`[OBSERVE] Planned outbound DM on ${platform}`, { umo, preview: content.slice(0, 120) })
      record(`[OBSERVE] ${content}`, [message.imageUrl, stickerSource].filter((item): item is string => Boolean(item)))
      return { ok: true, platform, umo, status: 'observed' }
    }

    const effectiveRhythm = opts?.rhythmOverride ?? this.config.rhythm
    const textToPlan = bodyText ? text : combinedText
    const steps = opts?.skipRhythm
      ? [{ kind: 'text' as const, content: bodyText || combinedText }]
      : planDeliverySteps(textToPlan, effectiveRhythm, Math.random, opts?.timing)
    if (!steps.length && message.imageUrl) steps.push({ kind: 'text', content: '' })
    const lastTextIndex = steps.findLastIndex((step) => step.kind === 'text')
    const delivered: string[] = []
    const media: string[] = []
    let result = unsent
    try {
      for (const [index, step] of steps.entries()) {
        if (!active()) return unsent
        if (step.kind === 'typing') {
          void adapter.sendTyping?.(umo).catch(() => undefined)
        } else if (step.kind === 'delay') {
          await this.sleepFn(step.delayMs)
        } else {
          const isLast = index === lastTextIndex
          const bubble = isLast && bodyText && link ? `${step.content}\n${link}` : step.content
          const imageUrl = isLast ? message.imageUrl : undefined
          if (!bubble && !imageUrl) continue
          result = await adapter.sendMessage(umo, { ...message, text: bubble, imageUrl })
          if (!result.ok) return result
          delivered.push(bubble)
          if (imageUrl) media.push(imageUrl)
        }
      }

      if (stickerSource && active()) {
        const image = await resolveStickerMedia(stickerSource)
        if (image && active()) {
          const sticker = await adapter.sendMessage(umo, { text: '', stickerMedia: image }).catch(() => unsent)
          if (sticker.ok) {
            media.push(stickerSource)
            return result.ok ? result : sticker
          }
        }
      }
      if (!result.ok && stickerId && active()) {
        result = await adapter.sendMessage(umo, { text: fallback })
        if (result.ok) delivered.push(fallback)
      }
      return result
    } finally {
      if (delivered.length || media.length) record(delivered.join('\n'), media)
    }
  }

  async publishPost(
    platform: PlatformId,
    content: string,
    opts?: { imageUrl?: string },
  ): Promise<PublishPostResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter || !adapter.publishPost) {
      return {
        ok: false,
        platform,
        status: 'not_supported',
        error: `Platform ${platform} does not support public posting.`,
      }
    }

    if (!this.config.features.publicPosting) {
      return {
        ok: false,
        platform,
        status: 'not_supported',
        error: 'Feature features.publicPosting is disabled in config.yaml.',
      }
    }

    if (this.config.outbox.observeMode) {
      logger.info(`[OBSERVE] Planned public post on ${platform}`, { preview: content.slice(0, 120) })
      this.store.addLifeEvent({
        kind: 'social_post',
        platform,
        title: `[OBSERVE] 计划在 ${platform} 发动态`,
        summary: content.slice(0, 200),
        visibility: 'public',
        sharedWithOwner: false,
      })
      this.store.recordRoam({
        platform,
        itemId: `observe-post-${Date.now()}`,
        url: '',
        title: `[OBSERVE] ${content.slice(0, 50)}`,
        author: 'self',
        summary: content,
        action: 'posted',
        sharedWithOwner: false,
      })
      return {
        ok: true,
        platform,
        status: 'observed',
      }
    }

    const todayPosts = this.store.countTodayRoamActions(platform, 'posted')
    if (todayPosts >= this.config.outbox.dailyLimits.maxPublicPostsPerDay) {
      return {
        ok: false,
        platform,
        status: 'error',
        error: `Daily safety limit reached for public posts on ${platform} (${todayPosts}/${this.config.outbox.dailyLimits.maxPublicPostsPerDay}).`,
      }
    }

    const result = await adapter.publishPost(content, opts)
    if (result.ok) {
      this.store.addLifeEvent({
        kind: 'social_post',
        platform,
        title: `在 ${platform} 发了一条动态`,
        summary: content.slice(0, 200),
        visibility: 'public',
        sharedWithOwner: false,
      })
      this.store.recordRoam({
        platform,
        itemId: result.postId ?? `post-${Date.now()}`,
        url: result.url ?? '',
        title: content.slice(0, 60),
        author: 'self',
        summary: content,
        action: 'posted',
        sharedWithOwner: false,
      })
    }
    return result
  }

  async browseFeed(
    platform: PlatformId,
    opts?: { tab?: string; limit?: number },
  ): Promise<RoamBrowseResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter || !adapter.browseFeed) {
      return {
        ok: false,
        platform,
        status: 'not_supported',
        items: [],
        error: `Platform ${platform} does not support browsing feed.`,
      }
    }
    const result = await adapter.browseFeed(opts)
    if (result.ok) {
      this.store.recordRoamTick(platform)
      for (const item of result.items.slice(0, 5)) {
        this.store.recordRoam({
          platform,
          itemId: item.itemId,
          url: item.url,
          title: item.title,
          author: item.author,
          summary: item.summary,
          action: 'viewed',
        })
      }
    }
    return result
  }

  async searchPlatform(
    platform: PlatformId,
    keyword: string,
    limit = 6,
  ): Promise<RoamBrowseResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter || !adapter.search) {
      return {
        ok: false,
        platform,
        status: 'not_supported',
        items: [],
        error: `Platform ${platform} does not support search.`,
      }
    }
    const result = await adapter.search(keyword, limit)
    if (result.ok) {
      this.store.recordRoamTick(platform)
      for (const item of result.items.slice(0, 5)) {
        this.store.recordRoam({
          platform,
          itemId: item.itemId,
          url: item.url,
          title: item.title,
          author: item.author,
          summary: item.summary,
          action: 'viewed',
        })
      }
    }
    return result
  }

  async inspectItem(platform: PlatformId, target: string): Promise<RoamInspectResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter || !adapter.inspectItem) {
      return {
        ok: false,
        platform,
        status: 'not_supported',
        error: `Platform ${platform} does not support inspecting items.`,
      }
    }
    const result = await adapter.inspectItem(target)
    if (result.ok && result.item) {
      this.store.recordRoam({
        platform,
        itemId: result.item.itemId,
        url: result.item.url,
        title: result.item.title,
        author: result.item.author,
        summary: result.item.summary,
        action: 'viewed',
      })
    }
    return result
  }

  async interactItem(
    platform: PlatformId,
    target: string,
    action: string,
    opts?: { commentText?: string },
  ): Promise<RoamInteractResult> {
    const adapter = this.adapters.get(platform)
    if (!adapter || !adapter.interact) {
      return {
        ok: false,
        platform,
        action,
        status: 'not_supported',
        error: `Platform ${platform} does not support interaction ${action}.`,
      }
    }

    const mappedAction = mapActionName(action)
    if (mappedAction === 'commented' && !this.config.features.publicCommenting) {
      return {
        ok: false,
        platform,
        action,
        status: 'not_supported',
        error: 'Feature features.publicCommenting is disabled in config.yaml.',
      }
    }
    if (this.config.outbox.observeMode && (mappedAction === 'commented' || mappedAction === 'liked')) {
      logger.info(`[OBSERVE] Planned interaction ${action} on ${platform}`, { target, commentText: opts?.commentText })
      return {
        ok: true,
        platform,
        action,
        status: 'ok',
        detail: `[OBSERVE] Planned ${action} on ${target}`,
      }
    }

    if (mappedAction === 'commented') {
      const count = this.store.countTodayRoamActions(platform, 'commented')
      if (count >= this.config.outbox.dailyLimits.maxPublicCommentsPerDay) {
        return {
          ok: false,
          platform,
          action,
          status: 'error',
          error: `Daily safety limit reached for public comments on ${platform} (${count}/${this.config.outbox.dailyLimits.maxPublicCommentsPerDay}).`,
        }
      }
    } else if (mappedAction === 'liked') {
      const count = this.store.countTodayRoamActions(platform, 'liked')
      if (count >= this.config.outbox.dailyLimits.maxLikesPerDay) {
        return {
          ok: false,
          platform,
          action,
          status: 'error',
          error: `Daily safety limit reached for likes on ${platform} (${count}/${this.config.outbox.dailyLimits.maxLikesPerDay}).`,
        }
      }
    }

    const result = await adapter.interact(target, action, opts)
    if (result.ok) {
      this.store.recordRoam({
        platform,
        itemId: target,
        url: target.startsWith('http') ? target : '',
        title: result.detail ?? `${action} ${target}`,
        author: '',
        summary: opts?.commentText ?? result.detail ?? action,
        action: mappedAction,
      })
    }
    return result
  }
}

function mapActionName(action: string): 'viewed' | 'liked' | 'coined' | 'favorited' | 'commented' {
  if (action === 'like') return 'liked'
  if (action === 'coin') return 'coined'
  if (action === 'favorite' || action === 'bookmark') return 'favorited'
  if (action === 'comment') return 'commented'
  return 'viewed'
}
