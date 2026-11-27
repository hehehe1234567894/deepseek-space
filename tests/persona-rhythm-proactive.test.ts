import os from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { PersonaEngine } from '../src/life/persona-engine.js'
import { shouldProactivelyContact, shouldRoamNow } from '../src/life/proactive-scheduler.js'
import { chunkIntoMessages, planDeliverySteps } from '../src/life/rhythm-engine.js'
import { LivingStore } from '../src/storage/living-store.js'
import { createTestConfig, createTestPersona } from './fixtures.js'

describe('PersonaEngine, RhythmEngine & ProactiveScheduler', () => {
  let store: LivingStore | null = null

  afterEach(() => {
    store?.close()
    store = null
  })

  it('builds dynamic prompt reflecting relationship stage, unshared roam discoveries, and etiquette', () => {
    const config = createTestConfig(os.tmpdir())
    const persona = createTestPersona()
    const engine = new PersonaEngine(persona, config)
    store = new LivingStore(':memory:')

    store.setRelationshipState('acquaintance', 30)
    store.addLifeEvent({
      kind: 'daily_experience',
      platform: 'offline',
      title: '想买旧书店的绝版画册',
      summary: '顺路去看看还在不在',
      status: 'planned',
    })
    store.addLifeEvent({
      kind: 'daily_experience',
      platform: 'offline',
      title: '出门散步',
      summary: '外面突然下大雨改天再去',
      status: 'skipped',
      reason: '外面突然下雨了',
    })
    store.recordRoam({
      platform: 'douyin',
      itemId: '7411223344',
      url: 'https://www.douyin.com/video/7411223344',
      title: '杭州小巷里的糖水铺',
      author: '探店达人',
      summary: '看起来超好吃',
      action: 'viewed',
    })

    store.setContextOverlay({
      promptText: '此刻有点想刷 B站，看看独立游戏新动态。',
      impulse: 'roam_bilibili',
      emotionalTone: 'bored',
      source: 'laya',
      confidence: 0.87,
      updatedAt: '2026-11-25T06:00:00.000Z',
      expiresAt: '2026-11-25T07:00:00.000Z',
    })

    const promptFamiliar = engine.buildSystemPrompt(store, new Date('2026-11-25T06:00:00.000Z'))
    expect(promptFamiliar).toContain('林夏')
    expect(promptFamiliar).toContain('杭州小巷里的糖水铺')
    expect(promptFamiliar).toContain('楼下便利店有三花猫')
    expect(promptFamiliar).not.toContain('在筹备个人画册')
    // Time comes from DSH's @deepseek-ai/dsh-time-context instead of manual prompt injection
    expect(promptFamiliar).not.toContain('当前当地时间')
    expect(promptFamiliar).toContain('此刻的内心状态与念头')
    expect(promptFamiliar).toContain('严禁AI八股文')
    expect(promptFamiliar).toContain('[想做] 想买旧书店的绝版画册')
    expect(promptFamiliar).toContain('[决定不做] 出门散步')
    expect(promptFamiliar).toContain('外面突然下雨了')
    expect(promptFamiliar).toContain('DOUYIN')

    store.setRelationshipState('close', 85)
    store.saveMemory({
      category: 'core',
      content: '核心设定：主人最怕冷，冬天要提醒多穿衣服',
      importance: 10,
    })
    store.saveMemory({
      category: 'hobby',
      content: '主人之前收藏了一家杭州武林夜市旁的芋泥甜品店',
      importance: 3,
      tags: ['美食'],
    })
    store.recordSocialMessage({
      platform: 'qq',
      umo: 'qq:private:10086',
      direction: 'inbound',
      senderId: '10086',
      content: '好想找一家杭州武林夜市的芋泥甜品店吃宵夜',
    })
    store.setWorldContext({
      city: '杭州',
      weatherText: '小雨',
      temperatureC: 14,
      weekdayLabel: '周五',
      isWeekend: false,
      lunarDate: '农历十月十八',
      summaryText: '周五（工作日） | 农历十月十八 | 杭州当前天气：小雨 14°C',
      fetchedAt: '2026-11-25T06:00:00.000Z',
    })

    const promptClose = engine.buildSystemPrompt(store, new Date('2026-11-25T06:00:00.000Z'))
    expect(promptClose).toContain('在筹备个人画册')
    expect(promptClose).toContain('偷偷写了一本生活日记')
    expect(promptClose).not.toContain('杭州武林夜市旁的芋泥甜品店')
    expect(promptClose).toContain('现实环境锚点：周五（工作日） | 农历十月十八 | 杭州当前天气：小雨 14°C')
    expect(promptClose).not.toContain('当前当地时间')
  })

  it('chunks long replies into 1-3 chat bubbles while preserving URLs', () => {
    const chunks = chunkIntoMessages(
      '第一句是吐槽，我等了半小时才轮到点单。\n第二句继续补充，太晚了我干脆改成外带。\n第三句发给你，我把店名抄在下一条！\n第四句结尾。',
      3,
    )
    expect(chunks).toHaveLength(3)
    expect(chunks[2]).toContain('第四句结尾')

    const urlMsg = '快来看这个视频 https://www.bilibili.com/video/BV1xx411c7mD 太搞笑了吧'
    expect(chunkIntoMessages(urlMsg, 3)).toEqual([urlMsg])

    // Explicit ||| markers and long Chinese clauses (>42 chars) split naturally
    expect(chunkIntoMessages('刚醒过来|||先去倒杯冰美式', 4)).toEqual(['刚醒过来', '先去倒杯冰美式'])
    const longSentence =
      '我刚才在楼下买咖啡的时候遇到那只三花猫了，结果它蹭了我一裤脚猫毛，顺便还偷走了我桌上的小鱼干！'
    const splitLong = chunkIntoMessages(longSentence, 4)
    expect(splitLong.length).toBeGreaterThanOrEqual(2)

    const steps = planDeliverySteps('好呀。\n等我一下！', {
      mode: 'natural',
      allowMultiMessage: true,
      typingEnabled: true,
      interMessageMinSeconds: 2,
      interMessageMaxSeconds: 4,
    }, () => 0.5)
    expect(steps.filter((s) => s.kind === 'text')).toHaveLength(1)
    expect(steps.some((s) => s.kind === 'typing')).toBe(true)
  })

  it('enforces quiet hours and cooldowns in ProactiveScheduler', () => {
    const config = createTestConfig(os.tmpdir()).proactive
    // UTC+8: 19:00 UTC = 03:00 local (in quietHours [0, 7])
    const quietNow = new Date('2026-11-25T19:00:00.000Z')
    const emptyState = {
      lastContactAt: null,
      lastContactByPlatform: {},
      lastRoamAt: null,
      lastRoamPlatform: null,
    }
    expect(shouldProactivelyContact(emptyState, quietNow, config)).toEqual({
      allowed: false,
      reason: 'quiet_hours',
    })
    expect(shouldRoamNow(emptyState, quietNow, config)).toEqual({
      allowed: false,
      reason: 'quiet_hours',
    })

    // UTC+8: 06:00 UTC = 14:00 local (outside quiet hours)
    const dayNow = new Date('2026-11-25T06:00:00.000Z')
    expect(shouldProactivelyContact(emptyState, dayNow, config).allowed).toBe(true)
    expect(
      shouldProactivelyContact(
        {
          ...emptyState,
          lastContactAt: '2026-11-25T05:30:00.000Z', // 30m ago < 120m
        },
        dayNow,
        config,
      ),
    ).toEqual({ allowed: false, reason: 'cooldown' })
  })
})
