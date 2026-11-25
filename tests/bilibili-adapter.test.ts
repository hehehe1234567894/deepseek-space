import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { BilibiliAdapter, extractBvid } from '../src/platforms/bilibili-adapter.js'
import { mixWbiKey, signWbiParams } from '../src/platforms/bilibili-wbi.js'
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
      if (s.includes('/reply/main')) {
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
})
