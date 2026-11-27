import { afterEach, describe, expect, it } from 'vitest'
import { LivingStore } from '../src/storage/living-store.js'

describe('LivingStore', () => {
  let store: LivingStore | null = null

  afterEach(() => {
    store?.close()
    store = null
  })

  it('persists, deduplicates, and searches memories', () => {
    store = new LivingStore(':memory:')
    const first = store.saveMemory({
      category: 'preference',
      content: '主人喜欢喝冰美式加少冰',
      importance: 6,
      tags: ['咖啡'],
    })
    const dup = store.saveMemory({
      category: 'preference',
      content: '主人喜欢喝冰美式加少冰',
      importance: 9,
      tags: ['饮食'],
    })

    expect(dup.id).toBe(first.id)
    expect(dup.importance).toBe(9)
    expect(dup.tags).toEqual(['咖啡', '饮食'])

    store.saveMemory({
      category: 'hobby',
      content: '周末喜欢在B站看独立游戏实况',
      importance: 7,
      tags: ['B站'],
    })

    const hits = store.searchMemories('冰美式')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.content).toContain('冰美式')
  })

  it('tracks roam history and marks items shared when outbound message mentions them', () => {
    store = new LivingStore(':memory:')
    store.recordRoam({
      platform: 'bilibili',
      itemId: 'BV1xx411c7mD',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '超离谱的独立游戏测评',
      author: '测试UP',
      summary: '全程高能',
      action: 'liked',
    })

    expect(store.listRoamHistory({ unsharedOnly: true })).toHaveLength(1)

    store.recordSocialMessage({
      platform: 'qq',
      umo: 'qq:private:10086',
      direction: 'outbound',
      senderId: 'self',
      content: '快看我刚在B站刷到的 https://www.bilibili.com/video/BV1xx411c7mD 笑死我了',
    })

    expect(store.listRoamHistory({ unsharedOnly: true })).toHaveLength(0)
    expect(store.listRecentMessages(5)).toHaveLength(1)
  })

  it('manages promises, mood state, and dsh session id', () => {
    store = new LivingStore(':memory:')
    const due = store.createPromise({
      content: '提醒主人睡觉',
      dueAt: '2026-01-01T10:00:00.000Z',
      preferredPlatform: 'qq',
    })
    store.createPromise({
      content: '明年去海边',
      dueAt: '2099-01-01T10:00:00.000Z',
      preferredPlatform: 'bilibili',
    })

    expect(store.listDuePromises('2026-11-25T12:00:00.000Z').map((p) => p.id)).toEqual([due.id])
    expect(store.fulfillPromise(due.id)).toBe(true)
    expect(store.listDuePromises('2026-11-25T12:00:00.000Z')).toHaveLength(0)

    const mood = store.setMoodState({ mood: '开心', energy: 120, activity: '看视频' })
    expect(mood.energy).toBe(100)
    expect(mood.mood).toBe('开心')

    store.setDshSessionId('session-abc123')
    expect(store.getDshSessionId()).toBe('session-abc123')
  })

  it('transitions life event statuses via updateLifeEventStatus and marks events shared on outbound messages', () => {
    store = new LivingStore(':memory:')
    const planned = store.addLifeEvent({
      id: 'evt-coffee-1',
      kind: 'daily_experience',
      platform: 'offline',
      title: '下楼买一杯冰美式',
      summary: '准备去街角咖啡店',
      status: 'planned',
    })
    const unrelated = store.addLifeEvent({
      id: 'evt-sketch-2',
      kind: 'daily_experience',
      platform: 'offline',
      title: '晚上给画册线稿铺底色',
      summary: '还要调整光影',
      status: 'done',
    })

    const updated = store.updateLifeEventStatus(planned.id, 'skipped', {
      reason: '外面突然下大雨了',
      summary: '改天晴了再去买',
    })
    expect(updated).toMatchObject({
      id: planned.id,
      status: 'skipped',
      reason: '外面突然下大雨了',
      summary: '改天晴了再去买',
    })
    expect(store.updateLifeEventStatus('evt-missing', 'done')).toBeNull()
    expect(store.listUnsharedLifeEvents(10)).toHaveLength(2)

    // Observe-mode mock outbound should NOT mark live life events as shared
    store.recordSocialMessage({
      platform: 'qq',
      umo: 'qq:private:10086',
      direction: 'outbound',
      senderId: 'self',
      content: '[OBSERVE] 本来想下楼买一杯冰美式',
    })
    expect(store.listUnsharedLifeEvents(10)).toHaveLength(2)

    // Real outbound message referencing the coffee event marks only that event shared
    store.recordSocialMessage({
      platform: 'qq',
      umo: 'qq:private:10086',
      direction: 'outbound',
      senderId: 'self',
      content: '本来打算下楼买一杯冰美式的，结果看外面下雨就算了',
    })
    const remainingUnshared = store.listUnsharedLifeEvents(10)
    expect(remainingUnshared.map((e) => e.id)).toEqual([unrelated.id])
  })

  it('supports Chinese sentence n-gram memory recall, memory decay, decision logs, and atomic promise claims', () => {
    store = new LivingStore(':memory:')

    // Unsegmented Chinese sentence search
    store.saveMemory({
      category: 'preference',
      content: '主人每次熬夜赶代码都会点一杯冰美式咖啡',
      importance: 6,
      tags: ['咖啡', '习惯'],
    })
    store.saveMemory({
      category: 'core',
      content: '主人最讨厌别人剧透悬疑电影结局',
      importance: 9,
      tags: ['电影'],
    })
    const recalled = store.searchMemories('昨天熬夜写代码想喝冰美式了', 5)
    expect(recalled).toHaveLength(1)
    expect(recalled[0]?.content).toContain('冰美式咖啡')

    // Stale memory decay: decrements importance < 8, keeps importance >= 8 intact
    const futureNow = new Date(Date.now() + 20 * 86_400_000)
    const decayedCount = store.decayOldMemories(futureNow, { staleDays: 14, minImportance: 2 })
    expect(decayedCount).toBe(1)
    const afterDecay = store.listMemories(10)
    expect(afterDecay.find((m) => m.content.includes('冰美式'))?.importance).toBe(5)
    expect(afterDecay.find((m) => m.content.includes('剧透'))?.importance).toBe(9)

    // Atomic claimDuePromises avoids double-claiming within lease window
    const due = store.createPromise({
      content: '九点提醒吃药',
      dueAt: '2026-11-25T01:00:00.000Z',
      preferredPlatform: 'qq',
    })
    const claimTime = new Date('2026-11-25T02:00:00.000Z')
    const claimed1 = store.claimDuePromises(claimTime.toISOString(), 10)
    expect(claimed1.map((p) => p.id)).toEqual([due.id])

    // Claiming again 3 minutes later inside 10m lease -> empty
    const claimed2 = store.claimDuePromises('2026-11-25T02:03:00.000Z', 10)
    expect(claimed2).toHaveLength(0)

    // Claiming 15 minutes later after lease expires -> reclaimed cleanly
    const claimed3 = store.claimDuePromises('2026-11-25T02:15:00.000Z', 10)
    expect(claimed3.map((p) => p.id)).toEqual([due.id])

    // Decision logs & daily wakeup counting
    const wakeNow = new Date()
    store.recordDecisionLog({
      kind: 'wakeup',
      source: 'laya',
      shouldWake: true,
      impulse: 'roam_bilibili',
      tone: 'bored',
      summary: '醒了',
      drives: store.getDriveState(),
      createdAt: wakeNow.toISOString(),
    })
    store.recordDecisionLog({
      kind: 'wakeup',
      source: 'laya',
      shouldWake: false,
      impulse: 'rest',
      tone: 'calm',
      summary: '继续休息',
      drives: store.getDriveState(),
      createdAt: wakeNow.toISOString(),
    })
    expect(store.countTodayAutonomousWakes(8, wakeNow)).toBe(1)

    // RuntimeOverrides & WorldContext round-trips
    store.setRuntimeOverrides({ observeMode: true, features: { publicCommenting: false } })
    expect(store.getRuntimeOverrides()).toMatchObject({
      observeMode: true,
      features: { publicCommenting: false },
    })
    store.setWorldContext({
      city: '杭州',
      weekdayLabel: '周三',
      isWeekend: false,
      lunarDate: '农历十月十七',
      summaryText: '周三（工作日） | 农历十月十七 | 杭州当前天气：晴朗 16°C',
      fetchedAt: wakeNow.toISOString(),
    })
    expect(store.getWorldContext()?.summaryText).toContain('杭州当前天气')
  })
})
