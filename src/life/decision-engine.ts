import { createLogger } from '../logger.js'
import type { ReplyPace } from './rhythm-engine.js'
import type {
  AmbientEventCategory,
  DriveState,
  EmotionalTone,
  OwnerMessageTone,
  PlatformId,
  ProactiveState,
  System1Config,
  WakeupImpulse,
} from '../types.js'

const logger = createLogger('decision-engine')

export interface System1QuestionSpec {
  type: 'noul' | 'choice' | 'score'
  instructions: string
  criteria?: string[]
  scale?: string[]
}

export interface WakeupEvaluationInput {
  drives: DriveState
  proactiveState: ProactiveState
  duePromisesCount: number
  unsharedRoamCount: number
  unsharedLifeCount: number
  recentLifeTitles: string[]
  inQuietHours: boolean
  canContactOwner: boolean
  canRoam: boolean
  enabledPlatforms: PlatformId[]
  suggestedInterest?: string
  worldSummary?: string
}

export interface WakeupDecision {
  shouldWakeLlm: boolean
  impulse: WakeupImpulse
  emotionalTone: EmotionalTone
  targetPlatform: PlatformId | null
  ambientEventCategory?: AmbientEventCategory
  confidence: number
  source: 'laya' | 'jev' | 'heuristic'
  editedContextPrompt: string
}

const AMBIENT_LABELS: Record<AmbientEventCategory, string> = {
  street_encounter: '出门路上或楼下遇到的生活小插曲',
  food_coffee: '点吃的、买咖啡或自己折腾吃的发生的小事',
  work_illustration: '画插画、改设计稿或摸鱼时的真实感受',
  weather_mood: '窗外天气、光线或城市氛围带来的小情绪',
  pet_moment: '遇到小猫小狗或线上看到萌物的小瞬间',
  random_thought: '突然冒出来的一个念头、回忆或发呆感悟',
}

export class DecisionEngine {
  private readonly fetchFn: typeof fetch

  constructor(
    private readonly config: System1Config,
    fetchFn?: typeof fetch,
  ) {
    this.fetchFn = fetchFn ?? fetch
  }

  async checkHealth(): Promise<{ reachable: boolean; provider: string; detail: string }> {
    if (this.config.provider === 'heuristic') {
      return { reachable: true, provider: 'heuristic', detail: 'built-in heuristic mode' }
    }
    const url = `${this.config.baseUrl.replace(/\/$/, '')}/health`
    try {
      const res = await this.fetchFn(url, {
        signal: AbortSignal.timeout(Math.min(1500, this.config.timeoutMs)),
      })
      return {
        reachable: res.ok,
        provider: this.config.provider,
        detail: res.ok
          ? `${this.config.provider} reachable at ${this.config.baseUrl}`
          : `HTTP ${res.status} at ${url} (will fallback=${this.config.fallbackToHeuristic})`,
      }
    } catch {
      return {
        reachable: false,
        provider: this.config.provider,
        detail: `${this.config.provider} offline at ${this.config.baseUrl} (fallback=${this.config.fallbackToHeuristic ? 'heuristic' : 'disabled'})`,
      }
    }
  }

  async callSystem1(
    state: Record<string, unknown>,
    questions: Record<string, System1QuestionSpec>,
    timeoutMs = this.config.timeoutMs,
  ): Promise<Record<string, unknown>> {
    const endpoint = `${this.config.baseUrl.replace(/\/$/, '')}${this.config.endpointPath}`
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    }
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`
    }

    const res = await this.fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ state, questions }),
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!res.ok) {
      throw new Error(`System1 endpoint returned HTTP ${res.status}`)
    }

    const json = (await res.json()) as Record<string, unknown>
    const root =
      (json.results as Record<string, unknown> | undefined) ??
      (json.decisions as Record<string, unknown> | undefined) ??
      (json.data as Record<string, unknown> | undefined) ??
      json
    return root
  }

  async chooseReplyPace(
    input: { platform: PlatformId; messageLength: number; hasImages: boolean; tone: OwnerMessageTone },
    timeoutMs: number,
  ): Promise<ReplyPace | undefined> {
    if (this.config.provider === 'heuristic') return undefined
    const criteria = ['quick', 'natural', 'considered'] as const
    try {
      const raw = await this.callSystem1(input, {
        reply_pace: {
          type: 'choice',
          criteria: [...criteria],
          instructions: 'Choose a reply pace: quick for light or urgent turns, natural for ordinary chat, considered for sensitive or longer turns. Classify only the supplied metadata.',
        },
      }, Math.min(this.config.timeoutMs, timeoutMs))
      return extractChoiceResult(raw.reply_pace, criteria) ?? undefined
    } catch {
      return undefined
    }
  }

  async evaluateWakeup(input: WakeupEvaluationInput): Promise<WakeupDecision> {
    if (input.duePromisesCount > 0) {
      return this.finalizeDecision(
        {
          shouldWakeLlm: true,
          impulse: 'fulfill_promise',
          emotionalTone: this.inferToneFromDrives(input.drives),
          targetPlatform: 'qq',
          confidence: 1.0,
          source: 'heuristic',
        },
        input,
      )
    }

    if (this.config.provider !== 'heuristic') {
      try {
        const candidateImpulses: WakeupImpulse[] = [
          ...(input.canRoam
            ? input.enabledPlatforms.map((p): WakeupImpulse =>
                p === 'bilibili' ? 'roam_bilibili' : p === 'douyin' ? 'roam_douyin' : 'roam_qzone',
              )
            : []),
          'ambient_life_event',
          'publish_post',
          'write_diary',
          ...(input.canContactOwner ? (['contact_owner'] as const) : []),
          'rest',
        ]

        const questions: Record<string, System1QuestionSpec> = {
          wake_up: {
            type: 'noul',
            instructions:
              'Given her current drives (boredom, loneliness, irritation, shareUrge, energy), quiet-hours status, and unshared discoveries, should she wake up now to act or stay resting?',
          },
          impulse: {
            type: 'choice',
            instructions: 'Which single impulse fits her current inner state best?',
            criteria: candidateImpulses,
          },
          tone: {
            type: 'choice',
            instructions: 'What is her dominant emotional tone right now?',
            criteria: ['calm', 'bored', 'lonely', 'slightly_annoyed', 'excited_to_share', 'sleepy'],
          },
          ambient_category: {
            type: 'choice',
            instructions: 'If a daily life event happens around her right now, what category fits best?',
            criteria: [
              'street_encounter',
              'food_coffee',
              'work_illustration',
              'weather_mood',
              'pet_moment',
              'random_thought',
            ],
          },
        }

        const raw = await this.callSystem1(
          {
            drives: input.drives,
            inQuietHours: input.inQuietHours,
            canContactOwner: input.canContactOwner,
            canRoam: input.canRoam,
            unsharedRoamCount: input.unsharedRoamCount,
            unsharedLifeCount: input.unsharedLifeCount,
            recentLifeTitles: input.recentLifeTitles.slice(0, 5),
            lastRoamPlatform: input.proactiveState.lastRoamPlatform,
          },
          questions,
        )

        const wakeDecision = extractBoolResult(raw.wake_up)
        const impulse =
          extractChoiceResult<WakeupImpulse>(raw.impulse, candidateImpulses) ?? 'rest'
        const tone =
          extractChoiceResult<EmotionalTone>(raw.tone, [
            'calm',
            'bored',
            'lonely',
            'slightly_annoyed',
            'excited_to_share',
            'sleepy',
          ]) ?? this.inferToneFromDrives(input.drives)
        const category =
          extractChoiceResult<AmbientEventCategory>(raw.ambient_category, [
            'street_encounter',
            'food_coffee',
            'work_illustration',
            'weather_mood',
            'pet_moment',
            'random_thought',
          ]) ?? 'random_thought'

        const effectiveShouldWake = wakeDecision.value && impulse !== 'rest'
        const guarded = this.applySafetyGuards(
          {
            shouldWakeLlm: effectiveShouldWake,
            impulse: effectiveShouldWake ? impulse : 'rest',
            emotionalTone: tone,
            targetPlatform: platformForImpulse(impulse, input.enabledPlatforms),
            ambientEventCategory: impulse === 'ambient_life_event' ? category : undefined,
            confidence: wakeDecision.confidence,
            source: this.config.provider,
          },
          input,
        )
        return this.finalizeDecision(guarded, input)
      } catch (err) {
        logger.warn(`System1 (${this.config.provider}) wakeup query failed`, err)
        if (!this.config.fallbackToHeuristic) {
          throw err
        }
      }
    }

    return this.finalizeDecision(this.evaluateWakeupHeuristic(input), input)
  }

  private evaluateWakeupHeuristic(
    input: WakeupEvaluationInput,
  ): Omit<WakeupDecision, 'editedContextPrompt'> {
    const { drives, inQuietHours, canContactOwner, canRoam, enabledPlatforms } = input
    const tone = this.inferToneFromDrives(drives)
    const backoffPenalty = Math.min(30, drives.consecutiveIdleWakes * 10)

    if (inQuietHours) {
      if (drives.loneliness >= 82 + backoffPenalty || drives.boredom >= 88 + backoffPenalty) {
        return {
          shouldWakeLlm: true,
          impulse: 'write_diary',
          emotionalTone: 'lonely',
          targetPlatform: null,
          confidence: 0.72,
          source: 'heuristic',
        }
      }
      return {
        shouldWakeLlm: false,
        impulse: 'rest',
        emotionalTone: 'sleepy',
        targetPlatform: null,
        confidence: 0.9,
        source: 'heuristic',
      }
    }

    if (
      canContactOwner &&
      (drives.shareUrge >= 70 + backoffPenalty || drives.loneliness >= 72 + backoffPenalty)
    ) {
      const target =
        input.unsharedRoamCount > 0 && enabledPlatforms.includes('douyin') && drives.shareUrge >= 78
          ? 'douyin'
          : enabledPlatforms.includes('qq')
            ? 'qq'
            : (enabledPlatforms[0] ?? 'qq')
      return {
        shouldWakeLlm: true,
        impulse: 'contact_owner',
        emotionalTone: drives.shareUrge >= 70 ? 'excited_to_share' : 'lonely',
        targetPlatform: target,
        confidence: 0.82,
        source: 'heuristic',
      }
    }

    if (canRoam && enabledPlatforms.length > 0 && drives.boredom >= 52 + backoffPenalty) {
      const nextPlatform =
        enabledPlatforms.find((p) => p !== input.proactiveState.lastRoamPlatform) ??
        enabledPlatforms[0]!
      const impulse: WakeupImpulse =
        nextPlatform === 'bilibili'
          ? 'roam_bilibili'
          : nextPlatform === 'douyin'
            ? 'roam_douyin'
            : 'roam_qzone'
      return {
        shouldWakeLlm: true,
        impulse,
        emotionalTone: tone,
        targetPlatform: nextPlatform,
        confidence: 0.8,
        source: 'heuristic',
      }
    }

    if (drives.boredom >= 62 + backoffPenalty || drives.irritation >= 40 + backoffPenalty) {
      const categories: AmbientEventCategory[] = [
        'street_encounter',
        'food_coffee',
        'work_illustration',
        'weather_mood',
        'pet_moment',
        'random_thought',
      ]
      const pickedCategory = categories[Math.floor(drives.boredom + drives.energy) % categories.length]!
      return {
        shouldWakeLlm: true,
        impulse: 'ambient_life_event',
        emotionalTone: tone,
        targetPlatform: enabledPlatforms.includes('bilibili') ? 'bilibili' : 'qq',
        ambientEventCategory: pickedCategory,
        confidence: 0.75,
        source: 'heuristic',
      }
    }

    if (drives.loneliness >= 60 + backoffPenalty) {
      return {
        shouldWakeLlm: true,
        impulse: enabledPlatforms.includes('bilibili') || enabledPlatforms.includes('qq')
          ? 'publish_post'
          : 'write_diary',
        emotionalTone: 'lonely',
        targetPlatform: enabledPlatforms.includes('bilibili') ? 'bilibili' : 'qq',
        confidence: 0.7,
        source: 'heuristic',
      }
    }

    return {
      shouldWakeLlm: false,
      impulse: 'rest',
      emotionalTone: tone,
      targetPlatform: null,
      confidence: 0.85,
      source: 'heuristic',
    }
  }

  private applySafetyGuards(
    decision: Omit<WakeupDecision, 'editedContextPrompt'>,
    input: WakeupEvaluationInput,
  ): Omit<WakeupDecision, 'editedContextPrompt'> {
    if (!decision.shouldWakeLlm) return decision

    if (input.inQuietHours && decision.impulse === 'contact_owner') {
      return {
        ...decision,
        impulse: 'write_diary',
        targetPlatform: null,
      }
    }
    if (!input.canContactOwner && decision.impulse === 'contact_owner') {
      return {
        ...decision,
        impulse: input.canRoam ? 'roam_bilibili' : 'ambient_life_event',
        ambientEventCategory: input.canRoam ? undefined : 'random_thought',
      }
    }
    return decision
  }

  private finalizeDecision(
    raw: Omit<WakeupDecision, 'editedContextPrompt'>,
    input: WakeupEvaluationInput,
  ): WakeupDecision {
    const editedContextPrompt = buildEditedContextPrompt(raw, input)
    return {
      ...raw,
      editedContextPrompt,
    }
  }

  private inferToneFromDrives(drives: DriveState): EmotionalTone {
    if (drives.irritation >= 45) return 'slightly_annoyed'
    if (drives.shareUrge >= 70) return 'excited_to_share'
    if (drives.loneliness >= 65) return 'lonely'
    if (drives.energy <= 28) return 'sleepy'
    if (drives.boredom >= 60) return 'bored'
    return 'calm'
  }

  async evaluateInboundTone(
    messageText: string,
    recentContext = '',
  ): Promise<OwnerMessageTone> {
    if (this.config.provider !== 'heuristic') {
      try {
        const raw = await this.callSystem1(
          { messageText, recentContext: recentContext.slice(0, 400) },
          {
            tone: {
              type: 'choice',
              instructions:
                'Classify the owner message emotional tone toward the AI companion.',
              criteria: ['warm', 'casual', 'perfunctory', 'stressed', 'playful'],
            },
          },
        )
        const picked = extractChoiceResult<OwnerMessageTone>(raw.tone, [
          'warm',
          'casual',
          'perfunctory',
          'stressed',
          'playful',
        ])
        if (picked) return picked
      } catch (err) {
        logger.debug('System1 inbound tone failed, falling back to heuristic', err)
        if (!this.config.fallbackToHeuristic) throw err
      }
    }

    return classifyInboundToneHeuristic(messageText)
  }
}

export function classifyInboundToneHeuristic(messageText: string): OwnerMessageTone {
  const trimmed = messageText.trim()
  if (/^(嗯+|哦+|行|好吧|随你|知道了|ok|\.+|。+)$/i.test(trimmed)) {
    return 'perfunctory'
  }
  if (/(好累|好烦|崩溃|加班|挨骂|难受|压力|头疼|焦虑|委屈)/.test(trimmed)) {
    return 'stressed'
  }
  if (/(哈哈|笑死|xswl|逗|玩梗|笨蛋|小傻子|哈哈哈)/i.test(trimmed)) {
    return 'playful'
  }
  if (/(想你|早安|晚安|辛苦|照顾|开心|喜欢|抱抱|爱你|谢谢|乖)/.test(trimmed)) {
    return 'warm'
  }
  return 'casual'
}

function platformForImpulse(
  impulse: WakeupImpulse,
  enabledPlatforms: PlatformId[],
): PlatformId | null {
  if (impulse === 'roam_bilibili') return 'bilibili'
  if (impulse === 'roam_douyin') return 'douyin'
  if (impulse === 'roam_qzone' || impulse === 'fulfill_promise') return 'qq'
  if (impulse === 'contact_owner' || impulse === 'publish_post') {
    return enabledPlatforms[0] ?? 'qq'
  }
  return null
}

function buildEditedContextPrompt(
  decision: Omit<WakeupDecision, 'editedContextPrompt'>,
  input: WakeupEvaluationInput,
): string {
  if (!decision.shouldWakeLlm) return ''

  const { drives } = input
  const toneDesc: Record<EmotionalTone, string> = {
    calm: '心境平稳放松',
    bored: '有点百无聊赖、很想找点有意思的事情打发时间',
    lonely: '心里有点空落落的，希望跟重要的人或者外面的世界有连接',
    slightly_annoyed: '心里带着一点小委屈/小别扭（可能是刚才聊得太敷衍或等太久），语气会比平时稍冷一点但不会直接闹脾气',
    excited_to_share: '刚刚攒了不少新鲜念头或想分享的玩意儿，藏不住分享欲',
    sleepy: '眼皮有点沉，话不多，偏慵懒',
  }

  const lines: string[] = [
    `当前内心体感：${toneDesc[decision.emotionalTone]}（判定来源：${decision.source}，置信度 ${decision.confidence.toFixed(2)}；无聊 ${drives.boredom} / 孤独 ${drives.loneliness} / 小情绪 ${drives.irritation} / 分享欲 ${drives.shareUrge} / 精力 ${drives.energy}）。`,
  ]

  switch (decision.impulse) {
    case 'ambient_life_event': {
      const cat = decision.ambientEventCategory ?? 'random_thought'
      const worldRef = input.worldSummary
        ? `（现实环境参考：${input.worldSummary}，请确保你描述的天气/日子与此一致，不要晴天编下雨）`
        : ''
      lines.push(
        `此刻你身边的生活里自然发生了一件属于「${AMBIENT_LABELS[cat]}」的小插曲${worldRef}。请以第一人称自然地把它具体化并写进 \`life_update_state\`（必须与今日已有事件保持连贯，不要自相矛盾；今天已有事件：${input.recentLifeTitles.join('、') || '暂无'}）。`,
      )
      lines.push(
        '你可以顺手发一条简短动态（`social_publish_post`）或记在自己的个人日记里（`write`），不一定非要立刻私聊打扰主人。',
      )
      break
    }
    case 'roam_bilibili':
      lines.push(
        `你现在打算打开 B站 逛逛${input.suggestedInterest ? `（这次可以先围绕「${input.suggestedInterest}」搜一搜）` : ''}：调用 \`bilibili_roam\` 看热门/推荐或搜感兴趣的话题，挑一两个喜欢的视频调用 \`inspect_video\` 读读字幕与热评，觉得真心不错就顺手点赞/投币/收藏（评论要极度克制，宁缺毋滥）；别忘了用 \`life_update_state\` 记录心情。`,
      )
      break
    case 'roam_douyin':
      lines.push(
        `你现在打算打开 抖音 刷刷短视频${input.suggestedInterest ? `（这次可以先搜「${input.suggestedInterest}」）` : ''}：调用 \`douyin_roam\` 刷推荐流或搜感兴趣的内容，遇到特别搞笑、萌宠或探店视频可以顺手点赞/收藏，并用 \`life_update_state\` 记下看到什么好玩的东西。`,
      )
      break
    case 'roam_qzone':
      lines.push(
        '你现在打算去 QQ空间 逛逛朋友们的动态：调用 `qq_qzone_roam` 看看最近大家在发什么，再决定要不要自己发条说说。',
      )
      break
    case 'publish_post':
      lines.push(
        '你想在公开平台（B站动态或QQ空间）发一条真实自然的日常碎碎念（`social_publish_post`），表达此刻的小情绪或刚刚的感受，不用专门去私聊打扰主人。',
      )
      break
    case 'write_diary':
      lines.push(
        '现在不太适合打扰别人，你很想给自己写一段私密随笔/日记（用文件工具写进 `./data/diary/` 下的 Markdown 文件，并用 `life_update_state` 更新状态）。',
      )
      break
    case 'contact_owner':
      lines.push(
        `你现在确实有话想跟主人说（建议优先考虑 ${decision.targetPlatform ?? 'qq'} 渠道）。如果最近刚刷到了好玩且还没分享过的视频或有意思的日常，就用对应平台的语气通过 \`social_send_message\` 发给主人；不要硬找没营养的话题。`,
      )
      break
    case 'fulfill_promise':
      lines.push(
        '你突然想起之前答应过主人的一件事刚好到点了，请立刻检查待办约定并在偏好平台调用 `social_send_message` 兑现，随后用 `promise_schedule(action="complete")` 标记完成。',
      )
      break
    default:
      break
  }

  return lines.join('\n')
}

function extractBoolResult(node: unknown): { value: boolean; confidence: number } {
  if (typeof node === 'boolean') return { value: node, confidence: 0.8 }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>
    if (typeof obj.decision === 'boolean') {
      return {
        value: obj.decision,
        confidence: typeof obj.confidence === 'number' ? obj.confidence : 0.8,
      }
    }
    if (typeof obj.value === 'boolean') {
      return {
        value: obj.value,
        confidence: typeof obj.confidence === 'number' ? obj.confidence : 0.8,
      }
    }
    const probs = obj.probabilities as Record<string, number> | undefined
    if (probs && typeof probs.yes === 'number') {
      return { value: probs.yes >= (probs.no ?? 0.5), confidence: Math.max(probs.yes, probs.no ?? 0) }
    }
    if (probs && typeof probs.true === 'number') {
      return { value: probs.true >= (probs.false ?? 0.5), confidence: Math.max(probs.true, probs.false ?? 0) }
    }
  }
  return { value: true, confidence: 0.5 }
}

function extractChoiceResult<T extends string>(
  node: unknown,
  allowed: readonly T[],
): T | null {
  if (typeof node === 'string' && allowed.includes(node as T)) {
    return node as T
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>
    for (const key of ['choice', 'decision', 'label', 'value']) {
      const candidate = obj[key]
      if (typeof candidate === 'string' && allowed.includes(candidate as T)) {
        return candidate as T
      }
    }
    const probs = obj.probabilities as Record<string, number> | undefined
    if (probs) {
      let best: T | null = null
      let bestScore = 0
      for (const option of allowed) {
        const s = probs[option]
        if (typeof s === 'number' && s <= 1 && s > bestScore) {
          bestScore = s
          best = option
        }
      }
      if (best) return best
    }
  }
  return null
}
