import { createLogger } from '../logger.js'
import type { LivingStore } from '../storage/living-store.js'
import type {
  AppConfig,
  OutboundPayload,
  PlatformId,
} from '../types.js'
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

  constructor(
    private readonly config: AppConfig,
    private readonly store: LivingStore,
  ) {}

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

    const combinedText = payload.link
      ? `${payload.text.trim()}\n${payload.link}`.trim()
      : payload.text.trim()

    const result = await adapter.sendMessage(umo, {
      ...payload,
      text: combinedText,
    })

    if (result.ok) {
      this.store.recordSocialMessage({
        platform,
        umo,
        direction: 'outbound',
        senderId: 'self',
        content: combinedText,
        media: payload.imageUrl ? [payload.imageUrl] : [],
      })
      this.store.recordContact(platform)
    }
    return result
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
    const result = await adapter.interact(target, action, opts)
    if (result.ok) {
      const mappedAction = mapActionName(action)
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
