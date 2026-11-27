import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tools'
import { BrowserManager } from '../browser/browser-manager.js'
import { loadAppConfig, loadPersonaConfig } from '../config.js'
import { PersonaEngine } from '../life/persona-engine.js'
import { createLogger } from '../logger.js'
import { BilibiliAdapter } from '../platforms/bilibili-adapter.js'
import { DouyinAdapter } from '../platforms/douyin-adapter.js'
import { QQAdapter } from '../platforms/qq-adapter.js'
import { SocialHub } from '../platforms/social-hub.js'
import { WeComAdapter } from '../platforms/wecom-adapter.js'
import { LivingStore } from '../storage/living-store.js'
import type { AppConfig, LifeEventStatus, PlatformId } from '../types.js'

const logger = createLogger('dsh-plugin')
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(PLUGIN_DIR, '../..')

export const name = 'living-companion'

export const inject = ['tools', 'systemPrompt'] as const

export interface Config {
  configPath?: string
}

export const Config: z<Config> = z.object({
  configPath: z.string().default(''),
})

type JsonPrimitive = string | number | boolean | null
type JsonVal = JsonPrimitive | JsonVal[] | { [key: string]: JsonVal }
type ToolResultObj<T> = T & { [key: string]: JsonVal }

function toToolOutput<T extends Record<string, unknown>>(obj: T): ToolResultObj<T> {
  return JSON.parse(JSON.stringify(obj)) as ToolResultObj<T>
}

function textRender(_args: unknown, value: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]
}

function resolvePluginConfig(config: Config): AppConfig {
  const daemonConfig = process.env.DSH_SPACE_DAEMON_CONFIG
  if (daemonConfig) return loadAppConfig(daemonConfig, REPO_ROOT)
  const candidate = config.configPath?.trim()
  if (candidate) {
    try {
      return loadAppConfig(candidate, process.cwd())
    } catch {
      return loadAppConfig(candidate, REPO_ROOT)
    }
  }
  try {
    return loadAppConfig(undefined, process.cwd())
  } catch {
    return loadAppConfig(undefined, REPO_ROOT)
  }
}

export function apply(ctx: Context, config: Config): void {
  const appConfig = resolvePluginConfig(config)
  const personaConfig = loadPersonaConfig(appConfig.persona.file, appConfig.persona.overrides)
  const store = new LivingStore(appConfig.storage.sqlitePath)
  const personaEngine = new PersonaEngine(personaConfig, appConfig)
  const browserManager = new BrowserManager(
    appConfig.storage.browserProfilesDir,
    appConfig.browser,
  )
  const hub = new SocialHub(appConfig, store)
  const sendingReplies = new Set<number>()

  if (appConfig.platforms.qq.enabled) {
    // Plugin mode uses outbound HTTP/QZone only; the daemon owns inbound OneBot WS.
    hub.register(new QQAdapter(appConfig, { browserManager, listenInbound: false }))
  }
  if (appConfig.platforms.bilibili.enabled) {
    hub.register(new BilibiliAdapter(appConfig, { browserManager, listenInbound: false }))
  }
  if (appConfig.platforms.douyin.enabled) {
    hub.register(new DouyinAdapter(appConfig, browserManager, { listenInbound: false }))
  }
  if (appConfig.platforms.wecom.enabled) {
    hub.register(new WeComAdapter(appConfig, { listenInbound: false }))
  }

  logger.info('Mounted living-companion DSH plugin', {
    sqlitePath: appConfig.storage.sqlitePath,
    adapters: hub.listAdapters().map((a) => a.id),
  })

  // Dispose resources cleanly when Cordis unloads this plugin
  ctx.effect(() => {
    return async () => {
      await hub.stopAll()
      await browserManager.closeAll()
      store.close()
    }
  })

  const isSessionActiveForCompanion = (sessionId?: string): boolean => {
    if (store.getConversationScope(sessionId)) return true
    const overrides = store.getRuntimeOverrides()
    const onlyBound = overrides.onlyBoundSessions ?? appConfig.dsh.onlyBoundSessions
    if (!onlyBound) return true
    if (!sessionId) return false
    const boundIds = overrides.boundSessionIds ?? appConfig.dsh.boundSessionIds
    if (boundIds.includes(sessionId)) return true
    return sessionId === store.getDshSessionId() || sessionId === store.getRoamSessionId()
  }

  const registerScopedTool = (definition: ToolDefinition) =>
    ctx.tools.register({
      ...definition,
      async execute(args, exec) {
        const scope = store.getConversationScope(exec.agent?.session?.id)
        if (scope?.inboundId !== undefined && definition.name !== 'social_send_message' &&
            definition.name !== 'memory_manage' && definition.name !== 'roam_history_query') {
          if (definition.name === 'social_publish_post' && !scope.outboundPlatforms?.includes((args as { platform?: PlatformId } | null)?.platform as PlatformId)) {
            return toToolOutput({ ok: false, error: '请先让主人明确指定要发布的平台和动作。' })
          }
          store.replies.noteSideEffect(scope.inboundId)
        }
        return definition.execute(args, exec)
      },
    }, {
      when: ({ agent }) => {
        const scope = store.getConversationScope(agent.session.id)
        if (scope?.consolidation) return definition.name === 'memory_manage'
        return isSessionActiveForCompanion(agent.session.id)
      },
    })

  // Dynamic living persona prompt section (uses unique section name so it never
  // collides with systemPrompt's root PERSONA_PREFIX_SECTION registration).
  ctx.systemPrompt.section({
    name: 'living-companion:persona',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 10,
    interpolate: false,
    text: (assembleCtx) => {
      const sid = (assembleCtx as { agent?: { session?: { id?: string } } } | undefined)?.agent
        ?.session?.id
      if (!isSessionActiveForCompanion(sid)) return ''
      return personaEngine.buildSystemPrompt(store, new Date(), Boolean(store.getConversationScope(sid)))
    },
  })

  // 1. Send private message to owner on QQ / Bilibili / Douyin
  registerScopedTool(
    defineTool({
      name: 'social_send_message',
      description:
        '向主人在指定社交平台（qq、bilibili、douyin、wecom）发送一对一私聊消息。根据内容调性和当前场景选择最合适的平台，并保留该平台特有的语气。',
      parameters: {
        platform: {
          type: 'string',
          required: true,
          enum: ['qq', 'bilibili', 'douyin', 'wecom'],
          description: '目标社交平台',
        },
        text: {
          type: 'string',
          required: true,
          description: '要发给主人的私聊正文内容',
        },
        link: {
          type: 'string',
          description: '可选：附带的视频或动态链接',
        },
        imageUrl: {
          type: 'string',
          description: '可选：附带的图片 URL（目前主要支持 QQ）',
        },
        stickerId: {
          type: 'string',
          description: `可选：发送配置中的表情包 ID。${Object.keys(appConfig.stickers ?? {}).join('、')}`,
        },
        reason: {
          type: 'string',
          description: '可选：选择这个平台和发送这条消息的简短原因',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            platform: { type: 'string', required: true },
            umo: { type: 'string', required: true },
            status: { type: 'string' },
            messageId: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args, exec) {
        const scope = store.getConversationScope(exec.agent?.session?.id)
        const platform = args.platform as PlatformId
        const umo = scope?.umo.startsWith(`${platform}:`) ? scope.umo : undefined
        if (scope?.inboundId !== undefined && !umo) {
          if (!scope.outboundPlatforms?.includes(platform)) {
            return toToolOutput({ ok: false, platform, umo: scope.umo, error: '请先让主人明确指定要发送的平台。' })
          }
          store.replies.noteSideEffect(scope.inboundId)
        }
        const inboundId = umo ? scope?.inboundId : undefined
        const job = inboundId === undefined ? null : store.replies.get(inboundId)
        if (umo && inboundId !== undefined && (sendingReplies.has(inboundId) ||
            (job ? job.state !== 'generating' : store.hasOutboundAfter(umo, inboundId)))) {
          return toToolOutput({ ok: true, platform, umo, status: 'already_sent' })
        }
        const payload = {
          text: args.text, link: args.link, imageUrl: args.imageUrl,
          stickerId: args.stickerId, reason: args.reason,
        }
        if (!payload.text.trim() && !payload.link && !payload.imageUrl && !payload.stickerId) {
          return toToolOutput({ ok: false, platform, umo: umo ?? '', error: '请提供要发送的内容。' })
        }
        const observeOnly = store.getRuntimeOverrides().observeMode ?? appConfig.outbox.observeMode
        if (job && !store.replies.prepare(job.id, {
          payload, rhythm: appConfig.rhythm, pace: scope?.pace ?? 'natural', observeOnly,
        }, Date.now())) {
          return toToolOutput({ ok: false, platform, umo: umo ?? '', error: '这轮回复已由另一发送处理。' })
        }
        if (inboundId !== undefined) sendingReplies.add(inboundId)
        try {
          const res = await hub.sendToOwner(platform, payload, umo, {
            timing: scope?.arrivedAt !== undefined && umo
              ? { elapsedMs: Math.max(0, Date.now() - scope.arrivedAt), pace: scope.pace } : undefined,
            replyJob: job ? { id: job.id, cursor: job.cursor, now: Date.now, observeOnly } : undefined,
          })
          return toToolOutput({
            ok: res.ok,
            platform: res.platform,
            umo: res.umo,
            ...(res.status !== undefined ? { status: res.status } : {}),
            ...(res.messageId !== undefined ? { messageId: res.messageId } : {}),
            ...(res.error !== undefined ? { error: res.error } : {}),
          })
        } finally {
          if (inboundId !== undefined) sendingReplies.delete(inboundId)
        }
      },
    }),
  )

  // 2. Publish public status/post on Bilibili or QQ QZone
  registerScopedTool(
    defineTool({
      name: 'social_publish_post',
      description:
        '在公开社交空间发表一条自己的生活动态/说说（支持 bilibili B站动态 或 qq QQ空间）。发完后会记入自己的生活记录中。',
      parameters: {
        platform: {
          type: 'string',
          required: true,
          enum: ['bilibili', 'qq'],
          description: '发布动态的目标平台',
        },
        content: {
          type: 'string',
          required: true,
          description: '动态正文内容，像真人在发日常一样自然',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            platform: { type: 'string', required: true },
            status: { type: 'string', required: true },
            postId: { type: 'string' },
            url: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        const res = await hub.publishPost(args.platform as PlatformId, args.content)
        return toToolOutput({
          ok: res.ok,
          platform: res.platform,
          status: res.status,
          ...(res.postId !== undefined ? { postId: res.postId } : {}),
          ...(res.url !== undefined ? { url: res.url } : {}),
          ...(res.error !== undefined ? { error: res.error } : {}),
        })
      },
    }),
  )

  // 3. Bilibili roaming & interaction
  registerScopedTool(
    defineTool({
      name: 'bilibili_roam',
      description:
        '像真人一样在 B站（Bilibili）漫游和使用各项功能：刷热门/首页推荐/关注动态、搜索视频、查看视频详情与热评、点赞、投币、收藏、发表评论。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['browse_feed', 'search', 'inspect_video', 'like', 'coin', 'favorite', 'comment'],
          description: '要执行的 B站操作',
        },
        tab: {
          type: 'string',
          enum: ['popular', 'rcmd', 'following'],
          description: 'browse_feed 时的栏目：popular(热门)、rcmd(首页推荐)、following(关注动态)',
        },
        keyword: {
          type: 'string',
          description: 'search 时的搜索关键词',
        },
        bvidOrUrl: {
          type: 'string',
          description: 'inspect_video / like / coin / favorite / comment 时的 BV 号或视频链接',
        },
        commentText: {
          type: 'string',
          description: 'comment 时的评论文本',
        },
        limit: {
          type: 'integer',
          description: 'browse_feed 或 search 返回的视频条数上限（默认 6）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            status: { type: 'string', required: true },
            items: { type: 'json' },
            item: { type: 'json' },
            detail: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        if (args.action === 'browse_feed') {
          const res = await hub.browseFeed('bilibili', { tab: args.tab, limit: args.limit })
          return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            items: res.items as unknown as JsonVal,
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (args.action === 'search') {
          if (!args.keyword?.trim()) {
            return toToolOutput<{ ok: boolean; status: string; error?: string }>({
              ok: false,
              status: 'error',
              error: 'search 操作必须提供 keyword',
            })
          }
          const res = await hub.searchPlatform('bilibili', args.keyword, args.limit ?? 6)
          return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            items: res.items as unknown as JsonVal,
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (args.action === 'inspect_video') {
          if (!args.bvidOrUrl?.trim()) {
            return toToolOutput<{ ok: boolean; status: string; error?: string }>({
              ok: false,
              status: 'error',
              error: 'inspect_video 操作必须提供 bvidOrUrl',
            })
          }
          const res = await hub.inspectItem('bilibili', args.bvidOrUrl)
          return toToolOutput<{ ok: boolean; status: string; item?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            ...(res.item ? { item: res.item as unknown as JsonVal } : {}),
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (!args.bvidOrUrl?.trim()) {
          return toToolOutput<{ ok: boolean; status: string; error?: string }>({
            ok: false,
            status: 'error',
            error: `${args.action} 操作必须提供 bvidOrUrl`,
          })
        }
        const res = await hub.interactItem('bilibili', args.bvidOrUrl, args.action, {
          commentText: args.commentText,
        })
        return toToolOutput<{ ok: boolean; status: string; detail?: string; error?: string }>({
          ok: res.ok,
          status: res.status,
          ...(res.detail ? { detail: res.detail } : {}),
          ...(res.error ? { error: res.error } : {}),
        })
      },
    }),
  )

  // 4. Douyin roaming & interaction
  registerScopedTool(
    defineTool({
      name: 'douyin_roam',
      description:
        '像真人一样在抖音（Douyin）网页端漫游：刷推荐信息流、搜索短视频、查看视频文案与评论、点赞、收藏、发评论，或按需检查抖音私信。如遇到登录墙或验证会如实提示，不绕过验证。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['browse_feed', 'search', 'inspect_video', 'like', 'bookmark', 'comment', 'check_dm'],
          description: '要执行的抖音操作',
        },
        keyword: {
          type: 'string',
          description: 'search 时的搜索关键词',
        },
        url: {
          type: 'string',
          description: 'inspect_video / like / bookmark / comment 时的抖音视频 URL 或视频 ID',
        },
        commentText: {
          type: 'string',
          description: 'comment 时的评论文本',
        },
        limit: {
          type: 'integer',
          description: 'browse_feed 或 search 返回条数（默认 3）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            status: { type: 'string', required: true },
            items: { type: 'json' },
            item: { type: 'json' },
            detail: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        if (args.action === 'browse_feed') {
          const res = await hub.browseFeed('douyin', { limit: args.limit ?? 3 })
          return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            items: res.items as unknown as JsonVal,
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (args.action === 'check_dm') {
          const res = await hub.checkDirectMessages('douyin', { emitInbound: false })
          return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            items: res.items as unknown as JsonVal,
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (args.action === 'search') {
          if (!args.keyword?.trim()) {
            return toToolOutput<{ ok: boolean; status: string; error?: string }>({
              ok: false,
              status: 'error',
              error: 'search 操作必须提供 keyword',
            })
          }
          const res = await hub.searchPlatform('douyin', args.keyword, args.limit ?? 6)
          return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            items: res.items as unknown as JsonVal,
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (args.action === 'inspect_video') {
          if (!args.url?.trim()) {
            return toToolOutput<{ ok: boolean; status: string; error?: string }>({
              ok: false,
              status: 'error',
              error: 'inspect_video 操作必须提供 url',
            })
          }
          const res = await hub.inspectItem('douyin', args.url)
          return toToolOutput<{ ok: boolean; status: string; item?: JsonVal; error?: string }>({
            ok: res.ok,
            status: res.status,
            ...(res.item ? { item: res.item as unknown as JsonVal } : {}),
            ...(res.error ? { error: res.error } : {}),
          })
        }
        if (!args.url?.trim()) {
          return toToolOutput<{ ok: boolean; status: string; error?: string }>({
            ok: false,
            status: 'error',
            error: `${args.action} 操作必须提供 url`,
          })
        }
        const res = await hub.interactItem('douyin', args.url, args.action, {
          commentText: args.commentText,
        })
        return toToolOutput<{ ok: boolean; status: string; detail?: string; error?: string }>({
          ok: res.ok,
          status: res.status,
          ...(res.detail ? { detail: res.detail } : {}),
          ...(res.error ? { error: res.error } : {}),
        })
      },
    }),
  )

  // 5. QQ QZone roaming
  registerScopedTool(
    defineTool({
      name: 'qq_qzone_roam',
      description: '逛一逛 QQ空间好友动态，看看最近大家都在发什么日常。',
      parameters: {
        limit: {
          type: 'integer',
          description: '最多读取的说说条数（默认 6）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            status: { type: 'string', required: true },
            items: { type: 'json' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        const res = await hub.browseFeed('qq', { limit: args.limit ?? 6 })
        return toToolOutput<{ ok: boolean; status: string; items?: JsonVal; error?: string }>({
          ok: res.ok,
          status: res.status,
          items: res.items as unknown as JsonVal,
          ...(res.error ? { error: res.error } : {}),
        })
      },
    }),
  )

  // 6. Update living mood / energy / activity & record personal experience
  registerScopedTool(
    defineTool({
      name: 'life_update_state',
      description:
        '更新自己此刻的情绪、精力值、正在做的事情，或记下一件刚发生在自己身上的日常小事/体验。',
      parameters: {
        mood: { type: 'string', description: '当前心情描述，如"刚看完一个超神视频很兴奋"' },
        energy: { type: 'integer', description: '当前精力值 0-100' },
        activity: { type: 'string', description: '此刻正在做什么' },
        eventId: {
          type: 'string',
          description: '可选：要更新状态的已有生活事件 ID（传入则会流转原事件状态，不再重复新建）',
        },
        experienceTitle: { type: 'string', description: '可选：新生活事件标题' },
        experienceSummary: { type: 'string', description: '可选：新生活事件详细描述' },
        experienceStatus: {
          type: 'string',
          enum: ['planned', 'done', 'skipped'],
          description: '可选：事件状态（planned=想做、done=已做、skipped=决定不做）',
        },
        experienceReason: {
          type: 'string',
          description: '可选：为什么想做、做了或决定不做的简短原因',
        },
        markSharedEventIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：已经在聊天里跟主人分享过、需要标记为已分享的生活事件 ID 列表',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            moodState: { type: 'json', required: true },
            relationshipState: { type: 'json' },
            lifeEvent: { type: 'json' },
          },
        },
        render: textRender,
      },
      async execute(args) {
        const moodState = store.setMoodState({
          ...(args.mood !== undefined ? { mood: args.mood } : {}),
          ...(args.energy !== undefined ? { energy: args.energy } : {}),
          ...(args.activity !== undefined ? { activity: args.activity } : {}),
        })

        for (const sharedId of args.markSharedEventIds ?? []) {
          if (sharedId.trim()) {
            store.markLifeEventShared(sharedId.trim())
          }
        }

        const lifeEvent = args.eventId?.trim()
          ? (store.updateLifeEventStatus(
              args.eventId.trim(),
              (args.experienceStatus as LifeEventStatus | undefined) ?? 'done',
              {
                reason: args.experienceReason,
                summary: args.experienceSummary,
                moodImpact: args.mood,
              },
            ) ?? undefined)
          : args.experienceTitle && args.experienceSummary
            ? store.addLifeEvent({
                kind: 'daily_experience',
                platform: 'offline',
                title: args.experienceTitle,
                summary: args.experienceSummary,
                status: (args.experienceStatus as LifeEventStatus | undefined) ?? 'done',
                reason: args.experienceReason,
                moodImpact: args.mood ?? moodState.mood,
              })
            : undefined
        return toToolOutput<{
          ok: boolean
          moodState: JsonVal
          relationshipState: JsonVal
          lifeEvent?: JsonVal
        }>({
          ok: true,
          moodState: moodState as unknown as JsonVal,
          relationshipState: store.getRelationshipState() as unknown as JsonVal,
          ...(lifeEvent ? { lifeEvent: lifeEvent as unknown as JsonVal } : {}),
        })
      },
    }),
  )

  // 7. Long-term memory management
  registerScopedTool(
    defineTool({
      name: 'memory_manage',
      description: '保存、搜索或列出关于主人和你们共同经历的长期记忆。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['save', 'search', 'list', 'replace', 'forget'],
          description: '记忆操作类型',
        },
        category: {
          type: 'string',
          description: 'save 时的分类，如 preference / habit / event / fact',
        },
        memoryId: {
          type: 'integer',
          description: 'replace/forget 时的现有记忆 ID，请先从本轮记忆或 search 确认。',
        },
        content: {
          type: 'string',
          description: 'save 时的记忆正文，或 replace 时更正后的完整正文',
        },
        importance: {
          type: 'integer',
          description: '重要程度 1-10（默认 6）',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '可选标签列表',
        },
        query: {
          type: 'string',
          description: 'search 时的关键词',
        },
        limit: {
          type: 'integer',
          description: 'list/search 返回条数上限',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            memory: { type: 'json' },
            memories: { type: 'json' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args, exec) {
        const scope = store.getConversationScope(exec.agent?.session?.id)
        if (args.action === 'replace' || args.action === 'forget') {
          const content = args.action === 'replace' ? args.content?.trim() : undefined
          if (!scope || !Number.isSafeInteger(args.memoryId) || (args.action === 'replace' && !content)) {
            return toToolOutput({ ok: false, error: '请使用已确认的记忆 ID，并在更正时提供新内容。' })
          }
          const memory = store.reviseMemory(args.memoryId!, scope, content)
          return memory ? toToolOutput({ ok: true, memory: memory as unknown as JsonVal })
            : toToolOutput({ ok: false, error: '此轮未明确授权更正，或这条记忆已撤回、不属于当前会话。' })
        }
        if (args.action === 'save') {
          if (!args.content?.trim()) {
            return toToolOutput<{ ok: boolean; error?: string }>({
              ok: false,
              error: 'save 操作必须提供 content',
            })
          }
          const memory = store.saveMemory({
            category: args.category ?? 'fact',
            content: args.content.trim(),
            importance: args.importance ?? 6,
            tags: args.tags,
            umo: scope?.umo,
            sourceMessageId: scope?.inboundId,
          })
          return toToolOutput<{ ok: boolean; memory?: JsonVal }>({
            ok: !memory.retiredAt,
            memory: memory as unknown as JsonVal,
          })
        }
        if (args.action === 'search') {
          const memories = store.searchMemories(args.query ?? '', args.limit ?? 10, scope)
          return toToolOutput<{ ok: boolean; memories?: JsonVal }>({
            ok: true,
            memories: memories as unknown as JsonVal,
          })
        }
        if (scope) return toToolOutput({ ok: false, error: '请用 search 并提供要查找的关键词。' })
        const memories = store.listMemories(args.limit ?? 15)
        return toToolOutput<{ ok: boolean; memories?: JsonVal }>({
          ok: true,
          memories: memories as unknown as JsonVal,
        })
      },
    }),
  )

  // 8. Promises & follow-up scheduling
  registerScopedTool(
    defineTool({
      name: 'promise_schedule',
      description: '记录或兑现答应过主人的约定/后续提醒（如"今晚十点提醒你早点休息"、"明天在B站发你那个教程"）。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['create', 'list', 'complete'],
          description: '约定操作类型',
        },
        content: {
          type: 'string',
          description: 'create 时的约定内容',
        },
        dueAt: {
          type: 'string',
          description: 'create 时的 ISO-8601 目标时间（例如 2026-11-25T22:00:00+08:00）',
        },
        preferredPlatform: {
          type: 'string',
          enum: ['qq', 'bilibili', 'douyin', 'wecom'],
          description: 'create 时优先通过哪个平台兑现约定',
        },
        promiseId: {
          type: 'string',
          description: 'complete 时的约定 ID',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            promise: { type: 'json' },
            promises: { type: 'json' },
            completed: { type: 'boolean' },
            dshScheduleId: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: textRender,
      },
      async execute(args, exec) {
        if (args.action === 'create') {
          if (!args.content?.trim() || !args.dueAt?.trim()) {
            return toToolOutput<{ ok: boolean; error?: string }>({
              ok: false,
              error: 'create 操作必须提供 content 和 dueAt',
            })
          }
          const promise = store.createPromise({
            content: args.content.trim(),
            dueAt: args.dueAt.trim(),
            preferredPlatform: (args.preferredPlatform as PlatformId | undefined) ?? 'qq',
          })

          // Optional bridge to official DSH Host Schedule when available and future-dated
          let dshScheduleId: string | undefined
          const dshSchedule = (ctx as { get?: (k: string) => unknown }).get?.('schedule') as
            | {
                create?: (
                  req: unknown,
                  actorSessionId?: string,
                ) => Promise<{ id?: string }>
              }
            | undefined
          const dueDate = new Date(args.dueAt.trim())
          if (
            dshSchedule?.create &&
            Number.isFinite(dueDate.getTime()) &&
            dueDate.getTime() > Date.now()
          ) {
            const actorSessionId = exec.agent?.session?.id
            const targetSessionId = store.getConversationScope(actorSessionId)
              ? store.getDshSessionId() ?? undefined
              : actorSessionId ?? store.getDshSessionId() ?? undefined
            try {
              const entry = await dshSchedule.create(
                {
                  title: args.content.trim().slice(0, 80),
                  prompt: `[约定到期提醒 | promiseId=${promise.id}] 你答应过主人：「${args.content.trim()}」。请用 ${promise.preferredPlatform} 调用 social_send_message 兑现，并调用 promise_schedule(action="complete", promiseId="${promise.id}")。`,
                  timing: { kind: 'at', at: dueDate.toISOString() },
                  target: targetSessionId
                    ? { kind: 'session', sessionId: targetSessionId }
                    : { kind: 'new_once' },
                },
                actorSessionId ?? targetSessionId,
              )
              if (entry?.id) dshScheduleId = entry.id
            } catch (err) {
              logger.warn('Optional DSH schedule bridge skipped', err)
            }
          }

          return toToolOutput<{ ok: boolean; promise?: JsonVal; dshScheduleId?: string }>({
            ok: true,
            promise: promise as unknown as JsonVal,
            ...(dshScheduleId ? { dshScheduleId } : {}),
          })
        }
        if (args.action === 'complete') {
          if (!args.promiseId?.trim()) {
            return toToolOutput<{ ok: boolean; error?: string }>({
              ok: false,
              error: 'complete 操作必须提供 promiseId',
            })
          }
          const completed = store.fulfillPromise(args.promiseId.trim())
          return toToolOutput<{ ok: boolean; completed?: boolean }>({
            ok: completed,
            completed,
          })
        }
        const promises = store.listPromises('pending', 20)
        return toToolOutput<{ ok: boolean; promises?: JsonVal }>({
          ok: true,
          promises: promises as unknown as JsonVal,
        })
      },
    }),
  )

  // 9. Query cross-platform roaming & posting history
  registerScopedTool(
    defineTool({
      name: 'roam_history_query',
      description: '查询最近自己在 B站、抖音、QQ 刷过的内容、发过的动态，以及哪些还没有分享给主人。',
      parameters: {
        platform: {
          type: 'string',
          enum: ['qq', 'bilibili', 'douyin'],
          description: '可选：按平台筛选',
        },
        unsharedOnly: {
          type: 'boolean',
          description: '是否只看尚未分享给主人的记录',
        },
        limit: {
          type: 'integer',
          description: '返回条数上限（默认 12）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean', required: true },
            records: { type: 'json', required: true },
          },
        },
        render: textRender,
      },
      async execute(args) {
        const records = store.listRoamHistory({
          platform: args.platform as PlatformId | undefined,
          unsharedOnly: args.unsharedOnly,
          limit: args.limit ?? 12,
        })
        return toToolOutput({
          ok: true,
          records: records as unknown as JsonVal,
        })
      },
    }),
  )
}
