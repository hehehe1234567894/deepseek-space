import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { BilibiliAdapter, extractBvid } from '../src/platforms/bilibili-adapter.js'
import { mixWbiKey, signWbiParams } from '../src/platforms/bilibili-wbi.js'
import type { InboundSocialEvent } from '../src/types.js'
import { createTestConfig } from './fixtures.js'

describe('BilibiliAdapter', () => {
  it('computes WBI mixin key and w_rid signature deterministically', () => {
    const imgKey = '7cd084941338484aae1ad9425b84077c'
    const subKey = '4932caff0ff746eab6f01bf08b70ac45'
    expect(mixWbiKey(imgKey + subKey)).toHaveLength(32)
    const signed = signWbiParams({ foo: 'bar', bvid: 'BV1xx411c7mD' }, imgKey, subKey, 1700000000)
    expect(signed).toContain('wts=1700000000')
    expect(signed).toMatch(/&w_rid=[0-9a-f]{32}$/)
  })

  it('extracts BV IDs from URLs and raw strings', () => {
    expect(extractBvid('https://www.bilibili.com/video/BV1xx411c7mD?p=1')).toBe('BV1xx411c7mD')
    expect(extractBvid('BV1ab411c7mD')).toBe('BV1ab411c7mD')
    expect(extractBvid('invalid')).toBeNull()
  })

  it('browses popular feed and searches videos via Web API', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url)
      if (s.includes('/popular')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              list: [
                {
                  bvid: 'BV1xx411c7mD',
                  title: '一个超治愈的独立游戏演示',
                  desc: '耗时两年制作',
                  owner: { name: '独立开发者阿明' },
                  stat: { view: 12000, like: 950, reply: 80, favorite: 300 },
                },
              ],
            },
          }),
        )
      }
      if (s.includes('/search/type')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              result: [
                {
                  bvid: 'BV1ab411c7mD',
                  title: '杭州 <em class="keyword">探店</em> Vlog',
                  author: '阿花爱吃饭',
                  description: '巷子里的宝藏小店',
                  play: 5400,
                },
              ],
            },
          }),
        )
      }
      return new Response(JSON.stringify({ code: -404 }), { status: 404 })
    })

    const adapter = new BilibiliAdapter(cfg, { fetchFn: fetchMock as unknown as typeof fetch })
    const feed = await adapter.browseFeed({ tab: 'popular', limit: 3 })
    expect(feed.ok).toBe(true)
    expect(feed.items[0]).toMatchObject({
      itemId: 'BV1xx411c7mD',
      title: '一个超治愈的独立游戏演示',
      author: '独立开发者阿明',
    })

    const search = await adapter.search('探店', 3)
    expect(search.ok).toBe(true)
    expect(search.items[0]?.title).toBe('杭州 探店 Vlog')
  })

  it('inspects video with hot comments, likes, posts dynamic, and sends DM', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.includes('/web-interface/nav')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              wbi_img: {
                img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
              },
            },
          }),
        )
      }
      if (s.includes('/view?bvid=BV1xx411c7mD')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              aid: 10001,
              cid: 20002,
              title: '周末随拍',
              desc: '西湖边散步',
              owner: { name: '林间客' },
              stat: { view: 888, like: 66, reply: 12, favorite: 20 },
            },
          }),
        )
      }
      if (s.includes('/x/player/wbi/v2')) {
        expect(s).toContain('w_rid=')
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              subtitle: {
                subtitles: [{ subtitle_url: '//aisubtitle.hdslb.com/bfs/subtitle/sub.json' }],
              },
            },
          }),
        )
      }
      if (s.includes('aisubtitle.hdslb.com')) {
        return new Response(
          JSON.stringify({
            body: [{ content: '大家好今天带大家逛西湖' }, { content: '天气非常舒服' }],
          }),
        )
      }
      if (s.includes('/reply/wbi/main')) {
        expect(s).toContain('w_rid=')
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              replies: [{ member: { uname: '路人甲' }, content: { message: '拍得真好看' } }],
            },
          }),
        )
      }
      if (s.includes('/archive/like') && init?.method === 'POST') {
        return new Response(JSON.stringify({ code: 0 }))
      }
      if (s.includes('/create/dyn') && init?.method === 'POST') {
        return new Response(JSON.stringify({ code: 0, data: { dyn_id_str: '987654321' } }))
      }
      if (s.includes('/send_msg') && init?.method === 'POST') {
        return new Response(JSON.stringify({ code: 0, data: { msg_key: '112233' } }))
      }
      return new Response(JSON.stringify({ code: -1 }), { status: 400 })
    })

    const adapter = new BilibiliAdapter(cfg, { fetchFn: fetchMock as unknown as typeof fetch })

    const detail = await adapter.inspectItem('https://www.bilibili.com/video/BV1xx411c7mD')
    expect(detail.ok).toBe(true)
    expect(detail.item?.topComments?.[0]?.text).toBe('拍得真好看')
    expect(detail.item?.transcript).toBe('大家好今天带大家逛西湖 天气非常舒服')

    const liked = await adapter.interact('BV1xx411c7mD', 'like')
    expect(liked.ok).toBe(true)

    const dyn = await adapter.publishPost('刚散完步回来心情真好')
    expect(dyn.ok).toBe(true)
    expect(dyn.url).toBe('https://t.bilibili.com/987654321')

    const dm = await adapter.sendMessage('bilibili:private:998877', { text: '推荐你看这个UP' })
    expect(dm.ok).toBe(true)
    expect(dm.messageId).toBe('112233')
  })

  it('enriches auth cookies with buvid3/buvid4 and uses random dev_id UUID on DM send', async () => {
    const cfg = createTestConfig(os.tmpdir())
    let capturedCookie = ''
    let capturedBody = ''

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.includes('/x/frontend/finger/spi')) {
        return new Response(
          JSON.stringify({ code: 0, data: { b_3: 'B3_MOCK', b_4: 'B4_MOCK' } }),
        )
      }
      if (s.includes('/send_msg') && init?.method === 'POST') {
        const headers = init.headers as Record<string, string>
        capturedCookie = headers.cookie ?? ''
        capturedBody = String(init.body ?? '')
        return new Response(JSON.stringify({ code: 0, data: { msg_key: '9988' } }))
      }
      return new Response(JSON.stringify({ code: -1 }), { status: 400 })
    })

    const adapter = new BilibiliAdapter(cfg, { fetchFn: fetchMock as unknown as typeof fetch })
    expect(await adapter.ensureBuvidCookies(undefined)).toBe('buvid3=B3_MOCK; buvid4=B4_MOCK')
    const res = await adapter.sendMessage('bilibili:private:998877', { text: '刚看到一个好视频' })
    expect(res.ok).toBe(true)
    expect(capturedCookie).toContain('buvid3=B3_MOCK')
    expect(capturedCookie).toContain('buvid4=B4_MOCK')

    const parsedBody = new URLSearchParams(capturedBody)
    const devId = parsedBody.get('msg[dev_id]') ?? ''
    expect(devId).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/)
    expect(devId).not.toBe('A1B2C3D4-E5F6-4789-9012-ABCDEF123456')
  })

  it('polls new owner Bilibili DMs while skipping baseline history and self messages', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.platforms.bilibili.sessdata = 's_ok'
    cfg.platforms.bilibili.biliJct = 'j_ok'
    cfg.platforms.bilibili.dedeUserId = '123456'

    const pollPayloads = [
      // Baseline poll -> historical seqno 10 ignored
      {
        code: 0,
        data: {
          messages: [
            {
              sender_uid: 998877,
              msg_seqno: 10,
              msg_type: 1,
              content: JSON.stringify({ content: '昨天发过的老消息' }),
              timestamp: 1700000000,
            },
          ],
        },
      },
      // Second poll -> seqno 11 (self) ignored, seqno 12 (text) & 13 (share) emitted
      {
        code: 0,
        data: {
          messages: [
            {
              sender_uid: 998877,
              msg_seqno: 10,
              msg_type: 1,
              content: JSON.stringify({ content: '昨天发过的老消息' }),
              timestamp: 1700000000,
            },
            {
              sender_uid: 123456,
              msg_seqno: 11,
              msg_type: 1,
              content: JSON.stringify({ content: '我自己发的' }),
              timestamp: 1700000010,
            },
            {
              sender_uid: 998877,
              msg_seqno: 12,
              msg_type: 1,
              content: JSON.stringify({ content: '我也超爱这个UP' }),
              timestamp: 1700000020,
            },
            {
              sender_uid: 998877,
              msg_seqno: 13,
              msg_type: 7,
              content: JSON.stringify({ title: '猫猫神作', url: 'https://www.bilibili.com/video/BV1ab411c7mD' }),
              timestamp: 1700000030,
            },
          ],
        },
      },
    ]

    let pollIdx = 0
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url)
      if (s.includes('/x/frontend/finger/spi')) {
        return new Response(JSON.stringify({ code: 0, data: { b_3: 'B3', b_4: 'B4' } }))
      }
      if (s.includes('/fetch_session_msgs')) {
        const body = pollPayloads[Math.min(pollIdx++, pollPayloads.length - 1)]!
        return new Response(JSON.stringify(body))
      }
      return new Response('{}', { status: 404 })
    })

    const received: InboundSocialEvent[] = []
    const adapter = new BilibiliAdapter(cfg, {
      fetchFn: fetchMock as unknown as typeof fetch,
      listenInbound: false,
    })
    await adapter.start((ev) => {
      received.push(ev)
    })

    const baselineEvents = await adapter.pollInboundMessages({ baselineOnly: true })
    expect(baselineEvents).toHaveLength(0)

    const newEvents = await adapter.pollInboundMessages()
    expect(newEvents).toHaveLength(2)
    expect(received).toHaveLength(2)
    expect(received[0]).toMatchObject({
      platform: 'bilibili',
      umo: 'bilibili:private:998877',
      text: '我也超爱这个UP',
    })
    expect(received[1]?.text).toContain('[B站分享] 猫猫神作')

    // Re-polling same seqno emits nothing
    expect(await adapter.pollInboundMessages()).toHaveLength(0)
    await adapter.stop()
  })
})
