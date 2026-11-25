import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { classifyPageChallenge, type BrowserManager } from '../src/browser/browser-manager.js'
import {
  DouyinAdapter,
  parseDouyinSearchCards,
  parseDouyinVideoSnapshot,
} from '../src/platforms/douyin-adapter.js'
import { createTestConfig } from './fixtures.js'

describe('DouyinAdapter & Challenge Detection', () => {
  it('classifies login walls and captchas cleanly without bypassing', () => {
    expect(
      classifyPageChallenge('https://www.douyin.com/', '请拖动滑块完成安全验证', 'douyin'),
    ).toMatchObject({ blocked: true, kind: 'challenge_detected' })

    expect(
      classifyPageChallenge('https://www.douyin.com/', '扫码登录后即可继续刷视频', 'douyin'),
    ).toMatchObject({ blocked: true, kind: 'login_required' })

    expect(
      classifyPageChallenge('https://www.douyin.com/video/7400001', '今天天气真不错 #日常', 'douyin'),
    ).toEqual({ blocked: false, kind: 'none' })
  })

  it('normalizes video snapshots and deduplicates search cards', () => {
    const snap = parseDouyinVideoSnapshot({
      url: 'https://www.douyin.com/video/7400001?modeFrom=user',
      title: '  小猫偷吃  小鱼干  ',
      author: '@猫奴日常',
      likes: '1.2万',
    })
    expect(snap).toMatchObject({
      platform: 'douyin',
      itemId: '7400001',
      url: 'https://www.douyin.com/video/7400001',
      author: '猫奴日常',
      title: '小猫偷吃 小鱼干',
    })

    const cards = parseDouyinSearchCards([
      { href: '/video/7400001?from=s', title: '小猫偷吃', author: '@猫奴' },
      { href: '/video/7400001?from=s2', title: '重复项', author: '@猫奴' },
      { href: '/video/7400002', title: '杭州深夜食堂', author: '吃货君', likes: '5200' },
    ])
    expect(cards).toHaveLength(2)
    expect(cards[1]?.url).toBe('https://www.douyin.com/video/7400002')
  })

  it('aborts cleanly when Douyin presents a verification challenge', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fakePage = {
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
    }
    const fakeBrowserManager = {
      withPage: vi.fn(async (_platform, fn) => fn(fakePage)),
      detectChallenge: vi.fn(async () => ({
        blocked: true,
        kind: 'challenge_detected' as const,
        reason: 'douyin 触发了安全验证/验证码',
      })),
      hasProfileData: () => true,
    } as unknown as BrowserManager

    const adapter = new DouyinAdapter(cfg, fakeBrowserManager)
    const res = await adapter.browseFeed({ limit: 2 })
    expect(res.ok).toBe(false)
    expect(res.status).toBe('challenge_detected')
  })
})
