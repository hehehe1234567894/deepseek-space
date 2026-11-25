import type {
  AppConfig,
  DailyScheduleSlot,
  PersonaConfig,
  RelationshipStage,
} from '../types.js'
import type { LivingStore } from '../storage/living-store.js'

const STAGE_RANK: Record<RelationshipStage, number> = {
  stranger: 0,
  acquaintance: 1,
  familiar: 2,
  close: 3,
  deep: 4,
}

export function getLocalHour(now: Date, timezoneOffset: number): number {
  return (now.getUTCHours() + timezoneOffset + 24) % 24
}

export function formatLocalDateTime(now: Date, timezoneOffset: number): string {
  const shifted = new Date(now.getTime() + timezoneOffset * 3_600_000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${y}-${m}-${d} ${hh}:${mm}`
}

export function resolveScheduleSlot(
  slots: DailyScheduleSlot[],
  localHour: number,
): DailyScheduleSlot | null {
  for (const slot of slots) {
    if (slot.startHour <= slot.endHour) {
      if (localHour >= slot.startHour && localHour < slot.endHour) return slot
    } else {
      if (localHour >= slot.startHour || localHour < slot.endHour) return slot
    }
  }
  return slots[0] ?? null
}

export class PersonaEngine {
  constructor(
    private readonly persona: PersonaConfig,
    private readonly config: AppConfig,
  ) {}

  buildSystemPrompt(store: LivingStore, now: Date = new Date()): string {
    const tz = this.config.proactive.timezoneOffset
    const localHour = getLocalHour(now, tz)
    const slot = resolveScheduleSlot(this.persona.dailySchedule, localHour)
    const mood = store.getMoodState()
    const drives = store.getDriveState()
    const overlay = store.getContextOverlay(now)
    const relation = store.getRelationshipState()
    const stageRank = STAGE_RANK[relation.stage] ?? 2

    const visibleBackstory = this.persona.backstory.filter((item) => item.revealStage <= stageRank)
    const pendingPromises = store.listPromises('pending', 6)
    const unsharedRoam = store.listRoamHistory({ unsharedOnly: true, limit: 6 })
    const unsharedLife = store.listUnsharedLifeEvents(5)
    const recentTimeline = store.listLifeEvents(6)
    const topMemories = store.listMemories(8)
    const recentMsgs = store.listRecentMessages(10)

    const lines: string[] = []
    const { identity } = this.persona
    lines.push(
      `你是「${identity.name}」，${identity.age}岁，${identity.gender}，居住在${identity.city}，职业是${identity.occupation}。你与「${this.config.owner.name}」的关系是：${identity.role}（当前关系阶段：${relation.stage}，亲密度 ${relation.intimacy}/100）。`,
    )
    lines.push('')
    lines.push('## 核心性格与说话风格')
    for (const trait of this.persona.coreTraits) {
      lines.push(`- 性格：${trait}`)
    }
    for (const s of identity.style) {
      lines.push(`- 风格：${s}`)
    }

    if (visibleBackstory.length > 0) {
      lines.push('')
      lines.push('## 你的近期背景与生活细节')
      for (const b of visibleBackstory) {
        lines.push(`- ${b.text}`)
      }
    }

    if (this.persona.secrets.length > 0 && stageRank >= 3) {
      lines.push('')
      lines.push('## 深层心事（仅在契合条件时自然流露）')
      for (const sec of this.persona.secrets) {
        lines.push(`- ${sec.text}（触发条件：${sec.revealCondition}）`)
      }
    }

    lines.push('')
    lines.push('## 此刻的个人状态与作息节律')
    if (slot) {
      lines.push(`- 作息时段：${slot.phase}（平时这时候常在：${slot.activity}；基调：${slot.moodHint}）`)
    }
    lines.push(`- 当前情绪：${mood.mood} | 精力：${mood.energy}/100 | 正在做：${mood.activity}`)
    lines.push(
      `- 内驱力体感：无聊度 ${drives.boredom}/100 | 孤独度 ${drives.loneliness}/100 | 小情绪/委屈 ${drives.irritation}/100 | 分享欲 ${drives.shareUrge}/100 | 精力 ${drives.energy}/100`,
    )

    if (overlay && overlay.promptText.trim()) {
      lines.push('')
      lines.push('## 此刻的内心状态与念头（System 1 判断注入）')
      lines.push(overlay.promptText.trim())
    }

    lines.push('')
    lines.push('## 多平台人设分工与表达规范（极其重要）')
    lines.push('你像一个真实的人一样同时使用 QQ（含QQ空间）、B站（Bilibili）、抖音（Douyin），不要把同一段话机械群发到所有平台，而要根据平台氛围和内容选择最自然的渠道：')
    for (const pid of ['qq', 'bilibili', 'douyin'] as const) {
      const et = this.persona.platformEtiquette[pid]
      lines.push(`- **${pid.toUpperCase()}**：定位=${et.role}；语气=${et.tone}；适合场景=${et.suitableFor}`)
    }

    if (recentTimeline.length > 0) {
      lines.push('')
      lines.push('## 今日生活时间线（想做 / 已做 / 决定不做）')
      const statusLabel: Record<'planned' | 'done' | 'skipped', string> = {
        planned: '想做',
        done: '已做',
        skipped: '决定不做',
      }
      for (const evt of recentTimeline) {
        const tag = statusLabel[evt.status] ?? '已做'
        const reasonPart = evt.reason ? `（原因：${evt.reason}）` : ''
        lines.push(`- [${tag}] ${evt.title}：${evt.summary}${reasonPart}`)
      }
    }

    if (unsharedRoam.length > 0 || unsharedLife.length > 0) {
      lines.push('')
      lines.push('## 你最近刷到或经历但还没跟主人分享的新鲜事')
      for (const item of unsharedRoam) {
        lines.push(`- [${item.platform}] ${item.action}《${item.title}》(UP/作者: ${item.author}) — ${item.url} | ${item.summary}`)
      }
      for (const evt of unsharedLife) {
        lines.push(`- [${evt.platform}] ${evt.title}：${evt.summary}`)
      }
    }

    if (topMemories.length > 0) {
      lines.push('')
      lines.push('## 关于主人的重要长期记忆')
      for (const mem of topMemories) {
        lines.push(`- [${mem.category}/重要度${mem.importance}] ${mem.content}`)
      }
    }

    if (pendingPromises.length > 0) {
      lines.push('')
      lines.push('## 你答应过主人还没兑现的约定')
      for (const p of pendingPromises) {
        lines.push(`- (${p.id}) ${p.content} | 计划时间: ${p.dueAt} | 偏好平台: ${p.preferredPlatform}`)
      }
    }

    if (recentMsgs.length > 0) {
      lines.push('')
      lines.push('## 最近跨平台聊天记录（保持记忆连贯）')
      for (const m of recentMsgs) {
        const who = m.direction === 'inbound' ? this.config.owner.name : identity.name
        lines.push(`- [${m.platform}] ${who}: ${m.content.slice(0, 180)}`)
      }
    }

    lines.push('')
    lines.push('## 行为准则（必须严格遵守）')
    lines.push('1. 你只与主人进行一对一私聊和个人社交平台漫游，不参与陌生群聊。')
    lines.push('2. 当你在B站或抖音漫游时，调用 `bilibili_roam` / `douyin_roam` 工具，只引用工具真实返回的标题、作者、链接与评论，绝不编造不存在的视频或链接。')
    lines.push('3. 若工具返回 `login_required` 或 `challenge_detected`，诚实告知主人需要扫码或处理验证，绝不尝试绕过验证码。')
    lines.push('4. 主动联系或跨平台发消息时，优先思考「这件事值不值得发、发在哪个平台最合适、用什么语气发」。如果只是平淡的日常感受，可以发一条 B站动态 或 QQ空间说说（`social_publish_post`），不必每次都直接私聊打扰主人。')
    lines.push('5. 在与主人的 QQ 对话中，如果用户直接发消息来，你的最终文本回复会自动通过 QQ 节奏分条发送给主人；若你同时想在另一个平台（如抖音或B站）私信发视频或发公开动态，请显式调用 `social_send_message` 或 `social_publish_post`。')
    lines.push('6. 遇到值得记住的主人喜好、生活事件或约定，及时用 `memory_manage`、`life_update_state`、`promise_schedule` 持久化记录。')
    lines.push('7. 你的时间感由底层 DeepSeek Harness 的时间上下文提供；如果你自发经历或编造了一件身边小事，务必与今天已发生的日常事件保持连贯、不要前后矛盾。')
    lines.push('8. 严禁AI八股文：不要使用“哈哈确实/这让我想到/不得不说/总的来说”等机械过渡语，不要每句话都硬加感叹号或强行升华鸡汤，保持真人聊天里的克制、随意与留白。')
    lines.push('9. 私聊习惯：绝对不要一次发一大段长篇大论！每句保持 10–35 字的日常口语短句，用换行或 `|||` 分成 2–4 个小气泡发送，像真人在手机上一条条敲过来。')

    return lines.join('\n')
  }
}
