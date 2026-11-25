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
    expect(resolveOwnerUmo('douyin', cfg.owner.channels)).toBe('douyin:private:dy_9988')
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
})
