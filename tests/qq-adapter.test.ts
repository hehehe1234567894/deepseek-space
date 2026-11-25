import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { parseOneBotMessage, QQAdapter } from '../src/platforms/qq-adapter.js'
import type { InboundSocialEvent } from '../src/types.js'
import { createTestConfig } from './fixtures.js'

describe('QQAdapter', () => {
  it('parses both array segments and CQ string OneBot messages', () => {
    expect(
      parseOneBotMessage([
        { type: 'text', data: { text: '在吗' } },
        { type: 'image', data: { url: 'https://img.example/a.png' } },
      ]),
    ).toEqual({
      text: '在吗',
      imageUrls: ['https://img.example/a.png'],
    })

    expect(
      parseOneBotMessage('快看这个 [CQ:image,file=a.jpg,url=https://img.example/b.png] 哈哈'),
    ).toEqual({
      text: '快看这个  哈哈',
      imageUrls: ['https://img.example/b.png'],
    })

    expect(
      parseOneBotMessage([
        {
          type: 'json',
          data: {
            data: JSON.stringify({
              prompt: '[QQ小程序]哔哩哔哩',
              meta: {
                detail_1: {
                  desc: '超好玩的独立游戏实况',
                  qqdocurl: 'https://www.bilibili.com/video/BV1xx411c7mD',
                },
              },
            }),
          },
        },
      ]),
    ).toEqual({
      text: '[分享卡片] 超好玩的独立游戏实况 https://www.bilibili.com/video/BV1xx411c7mD',
      imageUrls: [],
    })
  })

  it('strictly accepts private messages from owner and ignores group chats', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const received: InboundSocialEvent[] = []
    const adapter = new QQAdapter(cfg, { listenInbound: false })
    await adapter.start((event) => {
      received.push(event)
    })

    // Group message -> ignored
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'group',
        group_id: 777,
        user_id: 10086,
        message: '群里好热闹',
      }),
    )

    // Non-owner private message -> ignored
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 99999,
        message: '陌生人消息',
      }),
    )

    // Owner private message -> accepted
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10086,
        message_id: 42,
        sender: { nickname: '主人' },
        message: '晚上一起刷B站吗',
      }),
    )

    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      platform: 'qq',
      umo: 'qq:private:10086',
      senderId: '10086',
      text: '晚上一起刷B站吗',
    })
  })

  it('sends OneBot HTTP private messages and supports Official v2 fallback', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 88 } }), {
        status: 200,
      }),
    )
    const adapter = new QQAdapter(cfg, { fetchFn: fetchMock as unknown as typeof fetch })
    const res = await adapter.sendMessage('qq:private:10086', { text: '我刚在楼下买咖啡' })
    expect(res.ok).toBe(true)
    expect(res.messageId).toBe('88')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3000/send_private_msg',
      expect.objectContaining({ method: 'POST' }),
    )

    // Official v2 mode
    const officialCfg = createTestConfig(os.tmpdir())
    officialCfg.platforms.qq.mode = 'official_v2'
    officialCfg.platforms.qq.officialAppId = 'app-1'
    officialCfg.platforms.qq.officialClientSecret = 'sec-1'
    const officialFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'tok-abc', expires_in: 7200 }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'qq-msg-9' }), { status: 200 }))
    const officialAdapter = new QQAdapter(officialCfg, {
      fetchFn: officialFetch as unknown as typeof fetch,
    })
    const offRes = await officialAdapter.sendMessage('qq:private:OPENID_1', { text: '晚安' })
    expect(offRes.ok).toBe(true)
    expect(offRes.messageId).toBe('qq-msg-9')
  })
})
