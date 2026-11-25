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
    store.recordRoam({
      platform: 'douyin',
      itemId: '7411223344',
      url: 'https://www.douyin.com/video/7411223344',
      title: '杭州小巷里的糖水铺',
      author: '探店达人',
      summary: '看起来超好吃',
      action: 'viewed',
    })

    const promptFamiliar = engine.buildSystemPrompt(store, new Date('2026-11-25T06:00:00.000Z'))
    expect(promptFamiliar).toContain('林夏')
    expect(promptFamiliar).toContain('杭州小巷里的糖水铺')
    expect(promptFamiliar).toContain('楼下便利店有三花猫')
    expect(promptFamiliar).not.toContain('在筹备个人画册')
    expect(promptFamiliar).toContain('DOUYIN')

    store.setRelationshipState('close', 85)
    const promptClose = engine.buildSystemPrompt(store, new Date('2026-11-25T06:00:00.000Z'))
    expect(promptClose).toContain('在筹备个人画册')
    expect(promptClose).toContain('偷偷写了一本生活日记')
  })

  it('chunks long replies into 1-3 chat bubbles while preserving URLs', () => {
    const chunks = chunkIntoMessages(
      '第一句是吐槽。\n第二句继续补充。\n第三句发给你！\n第四句结尾。',
      3,
    )
    expect(chunks).toHaveLength(3)
    expect(chunks[2]).toContain('第四句结尾')

    const urlMsg = '快来看这个视频 https://www.bilibili.com/video/BV1xx411c7mD 太搞笑了吧'
    expect(chunkIntoMessages(urlMsg, 3)).toEqual([urlMsg])

    const steps = planDeliverySteps('好呀。\n等我一下！', {
      mode: 'natural',
      allowMultiMessage: true,
      typingEnabled: true,
      interMessageMinSeconds: 2,
      interMessageMaxSeconds: 4,
    }, () => 0.5)
    expect(steps.filter((s) => s.kind === 'text')).toHaveLength(2)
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
