import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SocialHub } from '../src/platforms/social-hub.js'
import type { SocialPlatformAdapter } from '../src/platforms/types.js'
import { formatUmo, parseUmo, resolveOwnerUmo } from '../src/platforms/umo.js'
import { LivingStore } from '../src/storage/living-store.js'
import { createTestConfig } from './fixtures.js'

describe('UMO & SocialHub', () => {
  let store: LivingStore | null = null

  afterEach(() => {
    store?.close()
    store = null
  })

  it('formats, parses, and resolves owner UMOs', () => {
    const cfg = createTestConfig(os.tmpdir())
    expect(formatUmo('qq', 'private', '10086')).toBe('qq:private:10086')
    expect(parseUmo('bilibili:private:998877')).toEqual({
      platform: 'bilibili',
      chatType: 'private',
      targetId: '998877',
    })
    expect(parseUmo('wecom:private:zhangsan')).toEqual({
      platform: 'wecom',
      chatType: 'private',
      targetId: 'zhangsan',
    })
    expect(resolveOwnerUmo('douyin', cfg.owner.channels)).toBe('douyin:private:dy_9988')
    expect(resolveOwnerUmo('wecom', cfg.owner.channels)).toBe('wecom:private:zhangsan')
    expect(() => parseUmo('invalid')).toThrow()
  })

  it('routes messages and public posts across platforms and logs history', async () => {
    const cfg = createTestConfig(os.tmpdir())
    store = new LivingStore(':memory:')
    const hub = new SocialHub(cfg, store)

    const sendSpy = vi.fn(async (umo: string) => ({
      ok: true,
      platform: 'bilibili' as const,
      umo,
      status: 'sent' as const,
      messageId: 'm-1',
    }))
    const postSpy = vi.fn(async () => ({
      ok: true,
      platform: 'bilibili' as const,
      status: 'published' as const,
      postId: 'dyn-1',
      url: 'https://t.bilibili.com/dyn-1',
    }))

    const mockAdapter: SocialPlatformAdapter = {
      id: 'bilibili',
      meta: {
        id: 'bilibili',
        displayName: 'B站',
        supportsDirectMessage: true,
        supportsPublicPost: true,
        supportsRoam: true,
      },
      start: async () => undefined,
      stop: async () => undefined,
      sendMessage: sendSpy,
      publishPost: postSpy,
    }

    hub.register(mockAdapter)
    const sendRes = await hub.sendToOwner('bilibili', {
      text: '这个UP主的新视频不错',
      link: 'https://www.bilibili.com/video/BV1xx411c7mD',
    })
    expect(sendRes.ok).toBe(true)
    expect(sendSpy).toHaveBeenCalledWith(
      'bilibili:private:998877',
      expect.objectContaining({
        text: '这个UP主的新视频不错\nhttps://www.bilibili.com/video/BV1xx411c7mD',
      }),
    )
    expect(store.listRecentMessages(5, 'bilibili')).toHaveLength(1)
    expect(store.getProactiveState().lastContactByPlatform.bilibili).toBeTruthy()

    const postRes = await hub.publishPost('bilibili', '今天画完了一张新插画！')
    expect(postRes.ok).toBe(true)
    expect(store.listUnsharedLifeEvents(5)).toHaveLength(1)
    expect(store.listRoamHistory({ platform: 'bilibili' })).toHaveLength(1)
  })

  it('enforces observeMode and daily anti-ban safety limits', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.outbox.observeMode = true
    store = new LivingStore(':memory:')
    const hub = new SocialHub(cfg, store)

    const sendSpy = vi.fn()
    const interactSpy = vi.fn(async () => ({
      ok: true,
      platform: 'bilibili' as const,
      action: 'coin',
      status: 'ok' as const,
    }))
    const postSpy = vi.fn(async () => ({
      ok: true,
      platform: 'bilibili' as const,
      status: 'published' as const,
      postId: 'dyn-live',
    }))

    hub.register({
      id: 'bilibili',
      meta: {
        id: 'bilibili',
        displayName: 'B站',
        supportsDirectMessage: true,
        supportsPublicPost: true,
        supportsRoam: true,
      },
      start: async () => undefined,
      stop: async () => undefined,
      sendMessage: sendSpy,
      publishPost: postSpy,
      interact: interactSpy,
    })

    const obsSend = await hub.sendToOwner('bilibili', { text: '观察模式测试' })
    expect(obsSend.status).toBe('observed')
    expect(sendSpy).not.toHaveBeenCalled()
    expect(store.getProactiveState().lastContactByPlatform.bilibili).toBeTruthy()

    const obsCoin = await hub.interactItem('bilibili', 'BV1xx411c7mD', 'coin')
    expect(obsCoin.ok).toBe(true)
    expect(obsCoin.status).toBe('observed')

    const obsFav = await hub.interactItem('bilibili', 'BV1xx411c7mD', 'favorite')
    expect(obsFav.ok).toBe(true)
    expect(obsFav.status).toBe('observed')
    expect(interactSpy).not.toHaveBeenCalled()

    const obsPost = await hub.publishPost('bilibili', '观察动态')
    expect(obsPost.status).toBe('observed')
    expect(postSpy).not.toHaveBeenCalled()

    // Live mode daily post limit enforcement (limit = 2; 1 already recorded above)
    cfg.outbox.observeMode = false
    const live1 = await hub.publishPost('bilibili', '真实动态1')
    expect(live1.ok).toBe(true)
    const live2 = await hub.publishPost('bilibili', '真实动态2（超限）')
    expect(live2.ok).toBe(false)
    expect(live2.error).toContain('Daily safety limit reached')

    // Live runtimeOverrides immediately override static config in SocialHub
    store.setRuntimeOverrides({ observeMode: true, features: { publicPosting: true } })
    const liveOverrideObs = await hub.publishPost('bilibili', '实时切换成试运行后')
    expect(liveOverrideObs.ok).toBe(true)
    expect(liveOverrideObs.status).toBe('observed')

    store.setRuntimeOverrides({ observeMode: false, features: { publicPosting: false } })
    const liveOverrideBlocked = await hub.publishPost('bilibili', '实时关掉发布开关')
    expect(liveOverrideBlocked.ok).toBe(false)
    expect(liveOverrideBlocked.status).toBe('not_supported')
  })

  it('splits proactive long messages into sequential short bubbles and attaches image only once', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.rhythm.mode = 'instant'
    store = new LivingStore(':memory:')
    const hub = new SocialHub(cfg, store, async () => undefined)

    const calls: Array<{ text: string; imageUrl?: string }> = []
    hub.register({
      id: 'qq',
      meta: {
        id: 'qq',
        displayName: 'QQ',
        supportsDirectMessage: true,
        supportsPublicPost: true,
        supportsRoam: true,
      },
      start: async () => undefined,
      stop: async () => undefined,
      sendMessage: async (umo, payload) => {
        calls.push({ text: payload.text, imageUrl: payload.imageUrl })
        return { ok: true, platform: 'qq', umo, status: 'sent' }
      },
    })

    const res = await hub.sendToOwner('qq', {
      text: '刚忙完手里的图|||你看这个猫猫视频笑死我了',
      imageUrl: 'https://img.example/cat.png',
    })
    expect(res.ok).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ text: '刚忙完手里的图', imageUrl: undefined })
    expect(calls[1]).toEqual({
      text: '你看这个猫猫视频笑死我了',
      imageUrl: 'https://img.example/cat.png',
    })
    expect(store.listRecentMessages(5, 'qq')).toHaveLength(1)
  })
})
