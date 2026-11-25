import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness, type HarnessSession, type RunResult } from '@deepseek-ai/dsh-sdk-client'
import { BrowserManager } from '../browser/browser-manager.js'
import { loadAppConfig, loadPersonaConfig } from '../config.js'
import { DecisionEngine } from '../life/decision-engine.js'
import {
  applyImpulseCompletionEffect,
  applyOwnerMessageEffect,
  evolveDrives,
} from '../life/drive-engine.js'
import {
  isInQuietHours,
  shouldProactivelyContact,
  shouldRoamNow,
} from '../life/proactive-scheduler.js'
import { createLogger } from '../logger.js'
import { BilibiliAdapter } from '../platforms/bilibili-adapter.js'
import { DouyinAdapter } from '../platforms/douyin-adapter.js'
import { QQAdapter } from '../platforms/qq-adapter.js'
import { SocialHub } from '../platforms/social-hub.js'
import { LivingStore } from '../storage/living-store.js'
import type {
  AppConfig,
  InboundSocialEvent,
  PersonaConfig,
  PlatformId,
  RhythmConfig,
} from '../types.js'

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
  'write',
  'glob',
  'grep',
])

export interface CompanionDaemonDeps {
  configPath?: string
  patchPath?: string
  harnessFactory?: (config: AppConfig, patchPath: string) => DeepSeekHarness
  decisionEngine?: DecisionEngine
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
  private readonly decisionEngine: DecisionEngine
  private readonly sleepFn: (ms: number) => Promise<void>

  private session: HarnessSession | null = null
  private roamSession: HarnessSession | null = null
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
    this.sleepFn = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.hub = new SocialHub(this.config, this.store, this.sleepFn)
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

    this.decisionEngine = deps.decisionEngine ?? new DecisionEngine(this.config.system1)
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
      system1: this.config.system1.provider,
      observeMode: this.config.outbox.observeMode,
      patchPath: this.patchPath,
    })

    await this.harness.start()
    await this.ensureSession('main')

    await this.hub.startAll(async (event) => {
      await this.enqueueTurn(() => this.handleInboundEvent(event))
    })

    if (this.config.proactive.enabled) {
      this.scheduleNextHeartbeat()
      logger.info(
        `Autonomous jittered heartbeat enabled (~${this.config.proactive.heartbeatTickMinutes} min ±30%)`,
      )
    }
  }

  private scheduleNextHeartbeat(): void {
    if (!this.running || !this.config.proactive.enabled) return
    const baseMs = this.config.proactive.heartbeatTickMinutes * 60_000
    const jitterFactor = 0.7 + Math.random() * 0.6 // 0.7x - 1.3x to avoid fixed robotic cadence
    const delayMs = Math.max(5_000, Math.round(baseMs * jitterFactor))
    this.heartbeatTimer = setTimeout(() => {
      void this.enqueueTurn(() => this.runHeartbeat()).finally(() => {
        this.scheduleNextHeartbeat()
      })
    }, delayMs)
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer)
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

  private async ensureSession(kind: 'main' | 'roam' = 'main'): Promise<HarnessSession> {
    // Rotate roam worker every 20 turns so browsing context stays lean
    if (kind === 'roam' && this.store.getRoamSessionTurns() >= 20) {
      logger.info('Rotating DSH roam worker session after 20 turns to avoid context bloat')
      this.roamSession = null
      this.store.setRoamSessionId(null)
      this.store.resetRoamSessionTurns()
    }

    if (kind === 'roam') {
      if (this.roamSession) return this.roamSession
      const savedRoamId = this.store.getRoamSessionId()
      if (savedRoamId) {
        try {
          this.roamSession = await this.harness.resumeSession(savedRoamId)
          logger.info(`Resumed persisted DSH roam worker session: ${savedRoamId}`)
          return this.roamSession
        } catch (err) {
          logger.warn(`Failed to resume roam session ${savedRoamId}, creating fresh worker`, err)
        }
      }
      const fresh = this.harness.session()
      this.store.setRoamSessionId(fresh.id)
      this.roamSession = fresh
      logger.info(`Created new DSH roam worker session: ${fresh.id}`)
      return fresh
    }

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

  private async runAgentTurn(
    prompt: string,
    sessionKind: 'main' | 'roam' = 'main',
  ): Promise<RunResult> {
    const session = await this.ensureSession(sessionKind)
    const result = await session.run(prompt)
    if (sessionKind === 'main') {
      if (result.sessionId && result.sessionId !== this.store.getDshSessionId()) {
        this.store.setDshSessionId(result.sessionId)
      }
    } else if (result.sessionId && result.sessionId !== this.store.getRoamSessionId()) {
      this.store.setRoamSessionId(result.sessionId)
    }
    return result
  }

  async handleInboundEvent(event: InboundSocialEvent): Promise<void> {
    logger.info(`Inbound message from ${event.platform}`, {
      umo: event.umo,
      preview: event.text.slice(0, 80),
    })

    const recentContext = this.store
      .listRecentMessages(4, event.platform)
      .map((m) => `${m.direction}: ${m.content}`)
      .join('\n')

    const ownerTone = await this.decisionEngine.evaluateInboundTone(event.text, recentContext)
    const now = new Date()
    const nextDrives = applyOwnerMessageEffect(this.store.getDriveState(), ownerTone, now)
    this.store.setDriveState(nextDrives)

    if (nextDrives.irritation >= 50) {
      this.store.setContextOverlay({
        promptText: `刚才主人的语气有点敷衍（小情绪 ${nextDrives.irritation}/100），你心里还有一点点小别扭，回复时别直接吵架，语气自然地稍微短一点、带一点真实小脾气。`,
        impulse: 'contact_owner',
        emotionalTone: 'slightly_annoyed',
        source: this.config.system1.provider,
        confidence: 0.8,
        updatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 20 * 60_000).toISOString(),
      })
    } else {
      this.store.setContextOverlay(null)
    }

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

    const result = await this.runAgentTurn(promptLines.join('\n'), 'main')
    const afterContactAt = this.store.getProactiveState().lastContactByPlatform[event.platform]
    const sentDirectlyViaTool = afterContactAt !== undefined && afterContactAt !== beforeContactAt

    const replyText = result.finalResponse.trim()
    if (replyText && !sentDirectlyViaTool) {
      const effectiveRhythm: RhythmConfig =
        nextDrives.irritation >= 55
          ? { ...this.config.rhythm, mode: 'slow', allowMultiMessage: false }
          : this.config.rhythm
      await this.deliverWithRhythm(event.platform, event.umo, replyText, effectiveRhythm)
    }
  }

  private async deliverWithRhythm(
    platform: PlatformId,
    umo: string,
    text: string,
    rhythmConfig: RhythmConfig = this.config.rhythm,
  ): Promise<void> {
    if (!this.running) return
    await this.hub.sendToOwner(platform, { text }, umo, { rhythmOverride: rhythmConfig })
  }

  async runHeartbeat(now: Date = new Date()): Promise<void> {
    if (!this.running) return

    const proactiveState = this.store.getProactiveState()
    const unsharedRoam = this.store.listRoamHistory({ unsharedOnly: true, limit: 10 })
    const unsharedEvents = this.store.listUnsharedLifeEvents(10)
    const recentEvents = this.store.listLifeEvents(6)
    const duePromises = this.store.listDuePromises(now.toISOString())

    // 1. Zero-token homeostatic drive evolution
    const evolvedDrives = evolveDrives(this.store.getDriveState(), {
      now,
      timezoneOffset: this.config.proactive.timezoneOffset,
      quietHours: this.config.proactive.quietHours,
      proactiveState,
      unsharedCount: unsharedRoam.length + unsharedEvents.length,
    })
    this.store.setDriveState(evolvedDrives)

    const inQuietHours = isInQuietHours(
      now,
      this.config.proactive.timezoneOffset,
      this.config.proactive.quietHours,
    )
    const contactGate = shouldProactivelyContact(proactiveState, now, this.config.proactive)
    const roamGate = shouldRoamNow(proactiveState, now, this.config.proactive)

    const enabledPlatforms: PlatformId[] = []
    if (this.config.platforms.bilibili.enabled) enabledPlatforms.push('bilibili')
    if (this.config.platforms.douyin.enabled) enabledPlatforms.push('douyin')
    if (this.config.platforms.qq.enabled && this.config.platforms.qq.enableQzoneBrowser) {
      enabledPlatforms.push('qq')
    }

    const suggestedInterest = this.pickRotatingInterest(enabledPlatforms, proactiveState.lastRoamPlatform)

    // 2. Ask System 1 (Laya / Jev / Heuristic) whether to wake LLM and how to steer context
    const decision = await this.decisionEngine.evaluateWakeup({
      drives: evolvedDrives,
      proactiveState,
      duePromisesCount: duePromises.length,
      unsharedRoamCount: unsharedRoam.length,
      unsharedLifeCount: unsharedEvents.length,
      recentLifeTitles: recentEvents.map((e) => e.title),
      inQuietHours,
      canContactOwner: this.config.features.proactiveContact && contactGate.allowed,
      canRoam: this.config.features.autonomousRoam && roamGate.allowed && enabledPlatforms.length > 0,
      enabledPlatforms,
      suggestedInterest,
    })

    if (
      !decision.shouldWakeLlm ||
      (decision.impulse === 'ambient_life_event' && !this.config.features.ambientLifeEvents)
    ) {
      logger.debug('System 1 decided to keep resting (0 LLM tokens spent)', {
        drives: evolvedDrives,
        tone: decision.emotionalTone,
      })
      return
    }

    // 3. Inject Laya-edited inner state prompt into SQLite so dsh-plugin renders it dynamically
    this.store.setContextOverlay({
      promptText: decision.editedContextPrompt,
      impulse: decision.impulse,
      emotionalTone: decision.emotionalTone,
      source: decision.source,
      confidence: decision.confidence,
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
    })

    const isRoamImpulse =
      decision.impulse === 'roam_bilibili' ||
      decision.impulse === 'roam_douyin' ||
      decision.impulse === 'roam_qzone'

    const sessionKind: 'main' | 'roam' = isRoamImpulse ? 'roam' : 'main'
    const beforeContactAt = this.store.getProactiveState().lastContactAt
    const beforeRoamCount = this.store.listRoamHistory({ limit: 200 }).length
    const beforeLifeCount = this.store.listLifeEvents(200).length
    const beforeMsgCount = this.store.listRecentMessages(200).length

    logger.info(`System 1 (${decision.source}) woke ${sessionKind} session`, {
      impulse: decision.impulse,
      tone: decision.emotionalTone,
      confidence: decision.confidence,
      targetPlatform: decision.targetPlatform,
    })

    const triggerPrompt =
      decision.impulse === 'fulfill_promise'
        ? [
            '[内部唤醒：有到点的约定需要兑现]',
            ...duePromises.map((p) => `- ID=${p.id} | 约定="${p.content}" | 偏好平台=${p.preferredPlatform}`),
            '请按 System 1 注入的当前内心状态完成约定并标记 `promise_schedule(action="complete")`。',
          ].join('\n')
        : `[内部自主唤醒 | 驱动意图=${decision.impulse}] 请结合系统提示词中「此刻的内心状态与念头」自然行动。`

    await this.runAgentTurn(triggerPrompt, sessionKind)
    if (sessionKind === 'roam') {
      this.store.incrementRoamSessionTurns()
    }

    const afterContactAt = this.store.getProactiveState().lastContactAt
    const sentOutbound = afterContactAt !== null && afterContactAt !== beforeContactAt
    const producedRealWork =
      sentOutbound ||
      this.store.listRoamHistory({ limit: 200 }).length > beforeRoamCount ||
      this.store.listLifeEvents(200).length > beforeLifeCount ||
      this.store.listRecentMessages(200).length > beforeMsgCount

    const updatedDrives = applyImpulseCompletionEffect(
      evolvedDrives,
      decision.impulse,
      now,
      producedRealWork,
    )
    if (sentOutbound) {
      updatedDrives.unansweredOutboundSince = now.toISOString()
    }
    this.store.setDriveState(updatedDrives)
  }

  private pickRotatingInterest(
    enabledPlatforms: PlatformId[],
    lastPlatform: PlatformId | null,
  ): string | undefined {
    const next =
      enabledPlatforms.find((p) => p !== lastPlatform) ?? enabledPlatforms[0]
    if (!next) return undefined
    const list =
      next === 'bilibili'
        ? this.config.platforms.bilibili.defaultInterests
        : next === 'douyin'
          ? this.config.platforms.douyin.defaultInterests
          : []
    if (list.length === 0) return undefined
    const historyCount = this.store.listRoamHistory({ platform: next, limit: 100 }).length
    return list[historyCount % list.length]
  }
}
