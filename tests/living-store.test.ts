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
})
