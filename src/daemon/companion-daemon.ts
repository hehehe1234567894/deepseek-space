import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness, type HarnessSession, type RunResult } from '@deepseek-ai/dsh-sdk-client'
import { BrowserManager } from '../browser/browser-manager.js'
import { loadAppConfig, loadPersonaConfig } from '../config.js'
import { shouldProactivelyContact, shouldRoamNow } from '../life/proactive-scheduler.js'
import { planDeliverySteps } from '../life/rhythm-engine.js'
import { createLogger } from '../logger.js'
import { BilibiliAdapter } from '../platforms/bilibili-adapter.js'
import { DouyinAdapter } from '../platforms/douyin-adapter.js'
import { QQAdapter } from '../platforms/qq-adapter.js'
import { SocialHub } from '../platforms/social-hub.js'
import { LivingStore } from '../storage/living-store.js'
import type { AppConfig, InboundSocialEvent, PersonaConfig, PlatformId } from '../types.js'

const logger = createLogger('daemon')
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(MODULE_DIR, '../..')

const SAFE_COMPANION_TOOLS = new Set([
  'social_send_message',
  'social_publish_post',
  'bilibili_roam',
  'douyin_roam',
  'qq_qzone_roam',
  'life_update_state',
  'memory_manage',
  'promise_schedule',
  'roam_history_query',
  'web_search',
  'web_fetch',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
  'read',
  'glob',
  'grep',
])

export interface CompanionDaemonDeps {
  configPath?: string
  patchPath?: string
  harnessFactory?: (config: AppConfig, patchPath: string) => DeepSeekHarness
  sleep?: (ms: number) => Promise<void>
}

export class CompanionDaemon {
  private readonly config: AppConfig
  private readonly persona: PersonaConfig
  private readonly patchPath: string
  private readonly store: LivingStore
  private readonly browserManager: BrowserManager
  private readonly hub: SocialHub
  private readonly qqAdapter: QQAdapter
  private readonly harness: DeepSeekHarness
  private readonly sleepFn: (ms: number) => Promise<void>

  private session: HarnessSession | null = null
  private turnQueue: Promise<void> = Promise.resolve()
  private heartbeatTimer: NodeJS.Timeout | null = null
  private running = false

  constructor(deps: CompanionDaemonDeps = {}) {
    this.config = loadAppConfig(deps.configPath, REPO_ROOT)
    this.persona = loadPersonaConfig(this.config.persona.file)
    this.patchPath = deps.patchPath ?? path.join(REPO_ROOT, 'cordis.patch.yml')
    this.store = new LivingStore(this.config.storage.sqlitePath)
    this.browserManager = new BrowserManager(
      this.config.storage.browserProfilesDir,
      this.config.browser,
    )
    this.hub = new SocialHub(this.config, this.store)
    this.qqAdapter = new QQAdapter(this.config, {
      browserManager: this.browserManager,
      listenInbound: true,
    })

    if (this.config.platforms.qq.enabled) {
      this.hub.register(this.qqAdapter)
    }
    if (this.config.platforms.bilibili.enabled) {
      this.hub.register(
        new BilibiliAdapter(this.config, { browserManager: this.browserManager }),
      )
    }
    if (this.config.platforms.douyin.enabled) {
      this.hub.register(new DouyinAdapter(this.config, this.browserManager))
    }

    this.sleepFn = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.harness = deps.harnessFactory
      ? deps.harnessFactory(this.config, this.patchPath)
      : this.createDefaultHarness()
  }

  private createDefaultHarness(): DeepSeekHarness {
    const harness = new DeepSeekHarness({
      cwd: REPO_ROOT,
      processCwd: REPO_ROOT,
      dshHome: this.config.dsh.dshHome,
      provider: this.config.dsh.provider,
      model: this.config.dsh.model,
      patches: [this.patchPath],
      approvalRequests: true,
      initializeTimeoutMs: 60_000,
    })

    harness.client.start()
    harness.client.onRequest(async (method, params) => {
      if (method !== 'approval/request') {
        throw new Error(`Unsupported SDK request: ${method}`)
      }
      const toolName = String(
        (params as { toolName?: string; tool?: string } | undefined)?.toolName ??
          (params as { tool?: string } | undefined)?.tool ??
          '',
      )
      if (
        this.config.dsh.permissionMode === 'danger-full-access' ||
        SAFE_COMPANION_TOOLS.has(toolName)
      ) {
        return { outcome: 'allowed-once' }
      }
      return { outcome: 'rejected' }
    })

    return harness
  }

  async start(): Promise<void> {
    if (this.running) return
    this.running = true

    logger.info('Starting DeepSeek Space companion daemon...', {
      persona: this.persona.identity.name,
      provider: this.config.dsh.provider,
      model: this.config.dsh.model,
      patchPath: this.patchPath,
    })

    await this.harness.start()
    await this.ensureSession()

    await this.hub.startAll(async (event) => {
      await this.enqueueTurn(() => this.handleInboundEvent(event))
    })

    if (this.config.proactive.enabled) {
      const intervalMs = this.config.proactive.heartbeatTickMinutes * 60_000
      this.heartbeatTimer = setInterval(() => {
        void this.enqueueTurn(() => this.runHeartbeat())
      }, intervalMs)
      logger.info(`Autonomous heartbeat enabled every ${this.config.proactive.heartbeatTickMinutes} min`)
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    await this.hub.stopAll()
    await this.browserManager.closeAll()
    await this.harness.close().catch((err) => {
      logger.warn('Error closing DeepSeekHarness', err)
    })
    this.store.close()
    logger.info('Companion daemon stopped cleanly.')
  }

  private async ensureSession(): Promise<HarnessSession> {
    if (this.session) return this.session
    const savedId = this.store.getDshSessionId()
    if (savedId) {
      try {
        this.session = await this.harness.resumeSession(savedId)
        logger.info(`Resumed persisted DSH session: ${savedId}`)
        return this.session
      } catch (err) {
        logger.warn(`Failed to resume session ${savedId}, starting fresh session`, err)
      }
    }
    const fresh = this.harness.session()
    this.store.setDshSessionId(fresh.id)
    this.session = fresh
    logger.info(`Created new DSH session: ${fresh.id}`)
    return fresh
  }

  private enqueueTurn(task: () => Promise<void>): Promise<void> {
    const next = this.turnQueue.then(async () => {
      if (!this.running) return
      try {
        await task()
      } catch (err) {
        logger.error('Turn execution failed', err)
      }
    })
    this.turnQueue = next
    return next
  }

  private async runAgentTurn(prompt: string): Promise<RunResult> {
    const session = await this.ensureSession()
    const result = await session.run(prompt)
    if (result.sessionId && result.sessionId !== this.store.getDshSessionId()) {
      this.store.setDshSessionId(result.sessionId)
    }
    return result
  }

  async handleInboundEvent(event: InboundSocialEvent): Promise<void> {
    logger.info(`Inbound message from ${event.platform}`, {
      umo: event.umo,
      preview: event.text.slice(0, 80),
    })

    this.store.recordSocialMessage({
      platform: event.platform,
      umo: event.umo,
      direction: 'inbound',
      senderId: event.senderId,
      content: event.text,
      media: event.imageUrls,
    })

    const beforeContactAt = this.store.getProactiveState().lastContactByPlatform[event.platform]

    const promptLines = [
      `[收到主人发来的 ${event.platform.toUpperCase()} 私聊消息 | UMO=${event.umo}]`,
      `内容：${event.text}`,
      ...(event.imageUrls && event.imageUrls.length > 0
        ? [`附带图片：${event.imageUrls.join(', ')}`]
        : []),
      '',
      '请像真实朋友一样自然回应：',
      '- 你的最终文本回复会按照真人打字节奏分条发回当前 QQ 私聊，因此回复时不要写多余的动作说明或自言自语。',
      '- 如需去 B站/抖音搜或确认资料、记住重要信息、定个约定，或同时在另一个平台发视频/发动态，直接调用相应工具。',
    ]

    const result = await this.runAgentTurn(promptLines.join('\n'))
    const afterContactAt = this.store.getProactiveState().lastContactByPlatform[event.platform]
    const sentDirectlyViaTool = afterContactAt !== undefined && afterContactAt !== beforeContactAt

    const replyText = result.finalResponse.trim()
    if (replyText && !sentDirectlyViaTool) {
      await this.deliverWithRhythm(event.platform, event.umo, replyText)
    }
  }

  private async deliverWithRhythm(
    platform: PlatformId,
    umo: string,
    text: string,
  ): Promise<void> {
    const adapter = this.hub.getAdapter(platform)
    const steps = planDeliverySteps(text, this.config.rhythm)
    for (const step of steps) {
      if (!this.running) break
      if (step.kind === 'typing') {
        await adapter?.sendTyping?.(umo)
      } else if (step.kind === 'delay') {
        await this.sleepFn(step.delayMs)
      } else if (step.kind === 'text') {
        await this.hub.sendToOwner(platform, { text: step.content }, umo)
      }
    }
  }

  async runHeartbeat(now: Date = new Date()): Promise<void> {
    if (!this.running) return

    // 1. Check due promises first
    const duePromises = this.store.listDuePromises(now.toISOString())
    if (duePromises.length > 0) {
      const list = duePromises
        .map((p) => `- ID=${p.id} | 约定="${p.content}" | 偏好平台=${p.preferredPlatform}`)
        .join('\n')
      logger.info(`Waking agent to fulfill ${duePromises.length} due promise(s)`)
      await this.runAgentTurn(
        [
          '[内部触发：有到点的主人约定需要兑现]',
          list,
          '请根据约定内容，选择最合适的平台调用 `social_send_message` 兑现（不要忘了调用 `promise_schedule(action="complete", promiseId=...)` 标记完成）。',
        ].join('\n'),
      )
      return
    }

    const proactiveState = this.store.getProactiveState()

    // 2. Check autonomous roaming gate
    const roamGate = shouldRoamNow(proactiveState, now, this.config.proactive)
    if (roamGate.allowed) {
      const candidatePlatforms: PlatformId[] = []
      if (this.config.platforms.bilibili.enabled) candidatePlatforms.push('bilibili')
      if (this.config.platforms.douyin.enabled) candidatePlatforms.push('douyin')
      if (this.config.platforms.qq.enabled && this.config.platforms.qq.enableQzoneBrowser) {
        candidatePlatforms.push('qq')
      }

      if (candidatePlatforms.length > 0) {
        // Prefer rotating away from last platform
        const nextPlatform =
          candidatePlatforms.find((p) => p !== proactiveState.lastRoamPlatform) ??
          candidatePlatforms[0]!
        const contactGate = shouldProactivelyContact(proactiveState, now, this.config.proactive)

        logger.info(`Autonomous roaming heartbeat on ${nextPlatform}`, {
          canContactOwner: contactGate.allowed,
        })

        const interests =
          nextPlatform === 'bilibili'
            ? this.config.platforms.bilibili.defaultInterests
            : nextPlatform === 'douyin'
              ? this.config.platforms.douyin.defaultInterests
              : ['好友日常']

        await this.runAgentTurn(
          [
            `[内部触发：自主社交漫游时间，这次你打开了 ${nextPlatform.toUpperCase()}]`,
            `你平常喜欢的方向：${interests.join('、')}。`,
            '请像一个真实的年轻人一样自在逛逛：',
            '1. 调用对应漫游工具（`bilibili_roam` / `douyin_roam` / `qq_qzone_roam`）刷一刷推荐或搜感兴趣的话题，挑一两个感兴趣的点进去看看详情和评论；遇到真实喜欢的可以顺手点赞/收藏/评论。',
            '2. 用 `life_update_state` 更新一下你此刻的心情和在做的事；如果你刷到了特别有感触的事，也可以顺手发一条 `social_publish_post`（B站动态或QQ空间说说）。',
            contactGate.allowed
              ? '3. 目前不在静默时段且距上次联系已足够久：如果你真的刷到了很想分享给主人的视频或搞笑内容，可以根据调性选择在 QQ、B站私信 或 抖音私信 里调用 `social_send_message` 发给主人（不要硬找话题，觉得没必要也可以只更新状态不打扰）。'
              : `3. 目前处于 ${contactGate.reason} 阶段，这次只自己漫游记录，不要发私信打扰主人。`,
          ].join('\n'),
        )
        return
      }
    }

    // 3. If roaming is on cooldown but proactive contact is ready & unshared items exist
    const contactGate = shouldProactivelyContact(proactiveState, now, this.config.proactive)
    if (contactGate.allowed) {
      const unshared = this.store.listRoamHistory({ unsharedOnly: true, limit: 3 })
      const unsharedEvents = this.store.listUnsharedLifeEvents(2)
      if (unshared.length > 0 || unsharedEvents.length > 0) {
        logger.info('Autonomous proactive contact check triggered')
        await this.runAgentTurn(
          [
            '[内部触发：自主决定是否主动联系主人]',
            '你刚才或不久前有一些还没跟主人提过的新发现/生活动态（见系统提示词）。',
            '如果觉得自然且有分享欲，可以挑一个最合适的平台调用 `social_send_message` 跟主人聊一两句（比如把抖音短视频直接发在抖音私信，B站长视频发在B站或QQ私聊）；如果觉得不急着打扰也可以跳过。',
          ].join('\n'),
        )
      }
    }
  }
}
